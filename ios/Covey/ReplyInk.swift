import QuartzCore
import SwiftUI
import UIKit

/// How a reply appears while it is written. The numbers were measured frame by frame on the person's reference recording
/// and are the same as on Covey Desktop (`packages/desktop/frontend/src/components/markdown/replyFade.ts`): change both.
///
/// Everything that has arrived is put in place about every 70 ms, with its final layout, and only its opacity then grows.
/// There is no blur, no movement and no cursor.
enum ReplyFade {
    /// Time between two pieces of text.
    static let tick = 0.07
    /// How long one piece takes from invisible to full, and on which curve.
    static let duration = 0.45
    static let curve = ReplyCurve(0.2, 0.6, 0.4, 1)
    /// A new row (list item, code block, table row, quote) comes in on a curve of its own on top of that of its text.
    static let rowDelay = 0.05
    static let rowDuration = 0.18
    static let rowCurve = ReplyCurve(0.42, 0, 0.58, 1)
    /// The bullet or number of a list item comes one piece later and more slowly.
    static let markerDelay = 0.075
    static let markerDuration = 0.28
    static let markerCurve = ReplyCurve(0, 0, 0.58, 1)
    /// Up to this many characters are shown at once. Of a larger backlog a part is shown with each piece, a larger one once the reply has ended.
    static let pieceLimit = 32
    static let liveShare = 6
    static let endShare = 3
    /// More than this in one arrival is not a model writing but a reply being caught up with; it is shown without animation.
    static let catchUp = 600
    /// The display stood still for this long (the app was in the background): what arrived meanwhile is shown without animation.
    static let standstill = 0.8

    static func text(_ age: Double) -> Double { curve(age / duration) }
    static func row(_ age: Double) -> Double { rowCurve((age - rowDelay) / rowDuration) }
    static func marker(_ age: Double) -> Double { markerCurve((age - markerDelay) / markerDuration) * text(age - markerDelay) }

    /// How many characters the next piece has.
    static func piece(backlog: Int, live: Bool) -> Int {
        min(backlog, max(pieceLimit, (backlog + (live ? liveShare : endShare) - 1) / (live ? liveShare : endShare)))
    }
}

/// A timing curve with the control points of CSS `cubic-bezier`.
struct ReplyCurve {
    private let x1: Double, y1: Double, x2: Double, y2: Double
    init(_ x1: Double, _ y1: Double, _ x2: Double, _ y2: Double) { self.x1 = x1; self.y1 = y1; self.x2 = x2; self.y2 = y2 }

    func callAsFunction(_ progress: Double) -> Double {
        if progress <= 0 { return 0 }
        if progress >= 1 { return 1 }
        func at(_ s: Double, _ a: Double, _ b: Double) -> Double { let r = 1 - s; return 3 * r * r * s * a + 3 * r * s * s * b + s * s * s }
        var low = 0.0, high = 1.0
        for _ in 0..<16 {
            let middle = (low + high) / 2
            if at(middle, x1, x2) < progress { low = middle } else { high = middle }
        }
        return at((low + high) / 2, y1, y2)
    }
}

/// What a block of the text being written shows in one frame.
struct ReplyInkFrame: Equatable {
    struct Fade: Equatable {
        /// Characters of the block, from the end of the fade before to this one's end.
        var end: Int
        var opacity: Double
    }
    /// Characters of the block that are shown.
    var reveal: Int
    /// The pieces that are not at full strength yet, from the oldest to the newest; they reach to `reveal`.
    var fades: [Fade]
    var row = 1.0
    var marker = 1.0

    func scaled(by factor: Double) -> ReplyInkFrame {
        guard factor < 1 else { return self }
        // What is already at full strength belongs to the same row, so there is nothing before the first fade to be scaled.
        return ReplyInkFrame(reveal: reveal, fades: fades.map { Fade(end: $0.end, opacity: $0.opacity * factor) }, row: row, marker: marker)
    }
}

/// Where the characters of a text lie in its blocks.
@MainActor
protocol ReplyInkText: AnyObject {
    /// All characters, as they are shown.
    var length: Int { get }
    /// The block that holds the last of `shown` characters, and how many of its own characters that leaves it.
    func locate(_ shown: Int) -> (index: Int, reveal: Int)?
    /// The characters before a block.
    func start(of index: Int) -> Int
    /// `shown`, or a little more if that would cut a Latin word or a number in two.
    func wordEnd(_ shown: Int) -> Int
}

/// Lets out one reply. It changes, for the view of the whole text, only when a block begins or is finished, or writing ends.
/// The frames in between go to `frames`, which only the blocks still coming in watch.
@MainActor
final class ReplyInkPacer: ObservableObject {
    final class Frames: ObservableObject {
        fileprivate struct Piece { var start: Int, end: Int, born: Double }
        fileprivate(set) var shown = 0
        fileprivate var pieces: [Piece] = []
        fileprivate var now = 0.0

        /// The state of one block that begins after `start` characters and has `count`.
        func frame(start: Int, count: Int) -> ReplyInkFrame {
            var frame = ReplyInkFrame(reveal: max(0, min(count, shown - start)), fades: [])
            for piece in pieces where piece.end > start && piece.start < start + count {
                if piece.start <= start {
                    frame.row = ReplyFade.row(now - piece.born); frame.marker = ReplyFade.marker(now - piece.born)
                } else if frame.fades.isEmpty {
                    frame.fades.append(.init(end: piece.start - start, opacity: 1))
                }
                frame.fades.append(.init(end: min(count, piece.end - start), opacity: ReplyFade.text(now - piece.born)))
            }
            return frame
        }

    }

    /// Changes only with a new piece, for the blocks that hold it.
    final class Pieces: ObservableObject {}

    let frames = Frames()
    let pieces = Pieces()
    private var text: ReplyInkText?
    private var blocks: ClosedRange<Int>?
    private var target = 0
    private var live = false
    private var active = false
    private var probe = ""
    private var nextPiece = 0.0
    private var last = 0.0
    private var link: CADisplayLink?
    private var returned = false
    private var observer: NSObjectProtocol?

    /// Whether the text is being written, and then the blocks still coming in (nil when all that shows is finished).
    /// The lengths are only counted while a reply is written, so opening an old conversation costs nothing.
    /// `opening`: the reply was seen before it had any text, so its first words come in like the rest.
    func sync(source: String, text: ReplyInkText, streaming: Bool, enabled: Bool, opening: () -> Bool) -> (writing: Bool, done: Int, blocks: ClosedRange<Int>?) {
        guard enabled, streaming || active else {
            if active { finish() }
            return (false, 0, nil)
        }
        self.text = text
        let count = text.length
        if !active {
            // Text that is already there is shown at once; only what arrives from now on comes in.
            active = true; target = 0; frames.pieces = []
            frames.shown = opening() ? 0 : count
            probe = String(source.prefix(64))
            watchReturn()
        } else if !source.hasPrefix(probe) {
            // The reply was replaced: do not continue from the old place.
            frames.shown = count; frames.pieces = []
            probe = String(source.prefix(64))
        } else if probe.count < 64 { probe = String(source.prefix(64)) }
        if count < target {
            // The end was read differently once more of it was there, or the reply is read again from an earlier place.
            // What was shown once does not come in a second time.
            if frames.shown > count { frames.pieces = frames.pieces.compactMap { $0.start >= count ? nil : .init(start: $0.start, end: min(count, $0.end), born: $0.born) } }
            seen = max(seen, frames.shown)
            frames.shown = min(frames.shown, count)
        } else if count - target > ReplyFade.catchUp || (returned && count > target) {
            frames.shown = count; frames.pieces = []; returned = false
        }
        if seen > frames.shown { frames.shown = min(seen, count) }
        if frames.shown >= seen { seen = 0 }
        target = count
        live = streaming
        if target > frames.shown || !frames.pieces.isEmpty || !streaming { start() }
        blocks = range
        let shownBlocks = text.locate(frames.shown).map { $0.index + 1 } ?? 0
        return (true, blocks?.lowerBound ?? shownBlocks, blocks)
    }
    private var seen = 0

    private var range: ClosedRange<Int>? {
        guard let text, let first = frames.pieces.first, let last = text.locate(frames.shown)?.index else {
            // The last block goes on growing, so it stays with the ones being written.
            return text?.locate(frames.shown).map { $0.index...$0.index }
        }
        return min(last, text.locate(first.start + 1)?.index ?? last)...last
    }

    private func start() {
        guard link == nil else { return }
        last = 0
        let link = CADisplayLink(target: ReplyInkTick(self), selector: #selector(ReplyInkTick.tick))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    private func pause() {
        link?.invalidate(); link = nil
    }

    private func finish() {
        pause()
        active = false; text = nil; target = 0; seen = 0; frames.pieces = []; blocks = nil; returned = false
        if let observer { NotificationCenter.default.removeObserver(observer) }
        observer = nil
    }

    /// Back from the background the reply has often gone on without the app. The part that was missed is shown at once.
    private func watchReturn() {
        guard observer == nil else { return }
        observer = NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.returned = true }
        }
    }

    fileprivate func step(_ now: Double) {
        guard let text else { pause(); return }
        let stood = last > 0 && now - last > ReplyFade.standstill
        last = now
        if stood { frames.shown = target; frames.pieces = [] }

        let before = frames.pieces.count
        frames.pieces.removeAll { now - $0.born >= ReplyFade.duration }
        var changed = stood || before > 0, grown = stood
        let backlog = target - frames.shown
        if backlog > 0, now >= nextPiece {
            // A steady beat: the frame it falls on does not add up.
            nextPiece = now - nextPiece < ReplyFade.tick / 2 ? nextPiece + ReplyFade.tick : now + ReplyFade.tick
            let piece = ReplyFade.piece(backlog: backlog, live: live)
            let end = piece == backlog ? target : min(target, text.wordEnd(frames.shown + piece))
            frames.pieces.append(.init(start: frames.shown, end: end, born: now))
            frames.shown = end
            changed = true; grown = true
        }
        if frames.pieces.isEmpty, frames.shown >= target {
            if !live { finish(); objectWillChange.send(); return }
            // Waiting for the network: nothing moves until more text arrives.
            pause()
        }
        guard changed else { return }
        if range != blocks { objectWillChange.send() }
        if grown { pieces.objectWillChange.send() }
        frames.objectWillChange.send()
        frames.now = now
    }

    deinit {
        link?.invalidate()
        if let observer { NotificationCenter.default.removeObserver(observer) }
    }
}

/// The display link keeps its target alive, so it gets this and not the pacer.
private final class ReplyInkTick: NSObject {
    private weak var pacer: ReplyInkPacer?
    init(_ pacer: ReplyInkPacer) { self.pacer = pacer }
    @MainActor @objc func tick(_ link: CADisplayLink) {
        guard let pacer else { link.invalidate(); return }
        pacer.step(link.targetTimestamp)
    }
}

/// Remembers that a reply was on screen before its first word. It is used up by the first text drawn, so nothing plays twice.
@MainActor
final class ReplyOpening {
    private var waiting = false
    func expect() { waiting = true }
    func take() -> Bool { defer { waiting = false }; return waiting }
}

/// A stretch of the text being written: a block, or a cell or row of a table. Views made from it stay the same between two pieces;
/// what changes with every frame is read from `frames` by the smallest views only, `ReplyFadingText` and `ReplyRowFade`.
struct ReplyInkPlace: Equatable {
    let frames: ReplyInkPacer.Frames
    let start: Int
    let count: Int
    /// Characters of it that are shown.
    let reveal: Int

    @MainActor init(frames: ReplyInkPacer.Frames, start: Int, count: Int) {
        self.frames = frames; self.start = start; self.count = count
        reveal = max(0, min(count, frames.shown - start))
    }

    @MainActor func part(from offset: Int, count: Int) -> ReplyInkPlace { ReplyInkPlace(frames: frames, start: start + offset, count: count) }

    static func == (a: Self, b: Self) -> Bool { a.frames === b.frames && a.start == b.start && a.count == b.count && a.reveal == b.reveal }
}

/// The newest pieces of a text coming in. The text is laid out once for each piece, by a hidden copy: the visible one lies over it,
/// so a change of opacity never has the page around it laid out again.
struct ReplyFadingText: View {
    let text: Text
    let place: ReplyInkPlace
    /// The text belongs to a row that comes in as a whole as well.
    var inRow = false
    var wraps = true

    var body: some View {
        text.hidden().accessibilityHidden(true).overlay(alignment: .topLeading) {
            Drawn(frames: place.frames, text: text, place: place, inRow: inRow).fixedSize(horizontal: !wraps, vertical: true)
        }
    }

    private struct Drawn: View {
        @ObservedObject var frames: ReplyInkPacer.Frames
        let text: Text
        let place: ReplyInkPlace
        let inRow: Bool

        var body: some View {
            let frame = frames.frame(start: place.start, count: place.count)
            text.textRenderer(ReplyInkTail(inRow ? frame.scaled(by: frame.row) : frame))
        }
    }
}

extension View {
    /// Comes in with the row that begins at `place`; unchanged without one.
    @ViewBuilder func replyRowFade(_ place: ReplyInkPlace?, marker: Bool = false) -> some View {
        if let place { modifier(ReplyRowFade(frames: place.frames, place: place, marker: marker)) } else { self }
    }
}

private struct ReplyRowFade: ViewModifier {
    @ObservedObject var frames: ReplyInkPacer.Frames
    let place: ReplyInkPlace
    let marker: Bool

    func body(content: Content) -> some View {
        let frame = frames.frame(start: place.start, count: max(1, place.count))
        content.opacity(marker ? frame.marker : frame.row)
    }
}

/// Draws the newest pieces of a text at their own opacity. Everything before them is drawn as usual.
struct ReplyInkTail: TextRenderer {
    /// Glyphs from the end of the text, newest last.
    private struct Band { var count: Int; var opacity: Double }
    private var bands: [Band] = []

    init(_ frame: ReplyInkFrame) {
        var end = 0
        for fade in frame.fades {
            if !(bands.isEmpty && fade.opacity >= 1) { bands.append(Band(count: fade.end - end, opacity: fade.opacity)) }
            end = fade.end
        }
    }

    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        var glyphs = 0
        for line in layout { for run in line { glyphs += run.count } }
        // Counted from the end, so that a difference between characters and glyphs earlier in the text does not matter.
        var next = glyphs - bands.reduce(0) { $0 + $1.count }
        var band = -1, opacity = 1.0, index = 0
        func advance() {
            while index >= next, band + 1 < bands.count {
                band += 1; opacity = bands[band].opacity; next += bands[band].count
            }
        }
        for line in layout {
            for run in line {
                advance()
                if index + run.count <= next || band + 1 >= bands.count {
                    // A copy of the context keeps the text's own color, which a separate layer would lose.
                    var faint = context
                    faint.opacity = context.opacity * opacity
                    faint.draw(run)
                    index += run.count
                    continue
                }
                for glyph in run {
                    advance()
                    var faint = context
                    faint.opacity = context.opacity * opacity
                    faint.draw(glyph)
                    index += 1
                }
            }
        }
    }
}

/// Three dots that fade one after another until the first text arrives: Desktop's `animate-pulse`,
/// from full to half and back in two seconds, each dot 150 ms after the one before.
struct ReplyWaitingDots: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var dimmed = false

    var body: some View {
        HStack(spacing: 5) {
            ForEach(0..<3) { index in
                Circle().fill(CoveyColor.stone).frame(width: 5, height: 5)
                    .opacity(dimmed ? 0.5 : 1)
                    .animation(reduceMotion ? nil : .timingCurve(0.4, 0, 0.6, 1, duration: 1).repeatForever(autoreverses: true).delay(Double(index) * 0.15),
                               value: dimmed)
            }
        }
        .frame(height: 24)
        .onAppear { dimmed = !reduceMotion }
        .accessibilityElement(children: .ignore)
        .accessibilityIdentifier("reply-generation-dots")
    }
}

/// A band of light that crosses a title while the model is thinking: Desktop's `shimmer`, left to right in two seconds.
struct ReplyShimmer: ViewModifier {
    var active: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var scheme
    @State private var width: CGFloat = 0
    @State private var phase: CGFloat = 0

    func body(content: Content) -> some View {
        if active, !reduceMotion {
            content
                .modifier(Band(phase: phase, width: width, dark: scheme == .dark))
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
                .onAppear {
                    phase = 0
                    withAnimation(.linear(duration: 2).repeatForever(autoreverses: false)) { phase = 1 }
                }
        } else {
            content
        }
    }

    private struct Band: ViewModifier, Animatable {
        var phase: CGFloat
        var width: CGFloat
        var dark: Bool
        var animatableData: CGFloat {
            get { phase }
            set { phase = newValue }
        }

        func body(content: Content) -> some View {
            // Desktop: three characters and 40 px to each side of the middle.
            let spread: CGFloat = 66
            let base = CoveyColor.stone
            let light = dark ? Color.white : base.opacity(0.2)
            let between = dark ? base.mix(with: .white, by: 0.5) : base.opacity(0.6)
            let middle = -spread + (width + spread * 2) * phase, size = max(1, width)
            content.foregroundStyle(LinearGradient(
                stops: [.init(color: base, location: 0), .init(color: between, location: 0.25), .init(color: light, location: 0.5),
                        .init(color: between, location: 0.75), .init(color: base, location: 1)],
                startPoint: UnitPoint(x: (middle - spread) / size, y: 0.5), endPoint: UnitPoint(x: (middle + spread) / size, y: 0.5)))
        }
    }
}
