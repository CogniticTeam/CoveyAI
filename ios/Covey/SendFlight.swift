import SwiftUI
import UIKit

/// A sent message leaves the composer as the text it was typed as, crosses the page and lands as its bubble.
/// The motion is taken from a screen recording, frame by frame; every number of it is here.
enum SendFlightTuning {
    /// The recording has 60 frames a second, at three pixels a point.
    static let frameRate = 60.0
    /// How far into its first changed frame the recorded motion already was. The recording cannot tell;
    /// two sends in it differ by a fifth of a frame, which puts this between 0.6 and 1.
    static let firstFrame = 0.8

    /// Pixels still to go to the right, in each frame after the tap, out of 582.
    static let across = SampledCurve(left: [432, 317, 228, 151, 100, 66, 43, 29, 19, 13, 9, 6, 4, 3, 2, 2, 1, 1, 1], of: 582, firstFrame: firstFrame)
    /// Pixels still to go upwards, out of 1144. It starts slowly and has a long tail; the way across is quick from the start.
    static let up = SampledCurve(left: [1113, 1039, 935, 796, 662, 539, 434, 349, 279, 226, 187, 153, 126, 104, 87, 72, 60, 49, 41, 34,
                                        28, 22, 18, 14, 11, 9, 7, 5, 4, 2, 2, 1, 1], of: 1144, firstFrame: firstFrame)
    /// Pixels the earlier messages still have to move up, out of 1164, measured on the second send of the recording.
    static let scroll = SampledCurve(left: [1116, 1007, 843, 724, 611, 480, 373, 284, 216, 156, 114, 80, 54, 34, 19, 8], of: 1164, firstFrame: firstFrame * 0.8)

    /// The text flies bare. Its bubble comes in around it, at full size, this long after the tap (0.09 s and 0.12 s in the two sends),
    /// and closes in on its colour: a third of what is missing is left after four and a half frames, nothing after eighteen.
    static let bubbleDelay = 0.105
    static let bubbleFade = 0.3
    static let bubblePace = 0.068
    /// The composer's hint returns with the bubble, not in the frame the text leaves.
    static let hintDelay = 0.105
    static let hintFade = 0.22
    /// The sign that an answer is on its way arrives this long after the tap and grows to its size.
    static let replySignDelay = 0.8
    static let replySignGrowth = 0.25

    /// A bubble taller than this many screens is too large a picture to move; it arrives the plain way.
    static let tallestFlight = 1.5
    /// How much less the composer comes down than the keyboard is high: it stops above the tab bar.
    static let composerStop: CGFloat = 66

    /// A flight that has not found where to land by now is called off.
    static let landingTimeout = 0.6
    static let longestFlight = 1.4
}

/// A motion read off a recording: what is left of the way at each frame, joined by a curve that never turns back.
struct SampledCurve {
    private let times: [Double]
    private let values: [Double]
    private let slopes: [Double]

    init(left: [Double], of whole: Double, firstFrame: Double, frameRate: Double = SendFlightTuning.frameRate) {
        var times = [0.0], values = [1.0]
        for (index, value) in left.enumerated() {
            times.append((Double(index) + firstFrame) / frameRate)
            values.append(value / whole)
        }
        times.append((Double(left.count) + firstFrame) / frameRate)
        values.append(0)
        self.times = times
        self.values = values
        // Fritsch–Carlson: the slope at a sample is the harmonic mean of the two beside it, so no overshoot between samples.
        let count = times.count
        let steps = (0..<count - 1).map { times[$0 + 1] - times[$0] }
        let rises = (0..<count - 1).map { (values[$0 + 1] - values[$0]) / steps[$0] }
        var slopes = [Double](repeating: 0, count: count)
        for index in 1..<count - 1 where rises[index - 1] * rises[index] > 0 {
            let before = 2 * steps[index] + steps[index - 1], after = steps[index] + 2 * steps[index - 1]
            slopes[index] = (before + after) / (before / rises[index - 1] + after / rises[index])
        }
        // It leaves at the pace of its first frame, unless the second frame is faster: then it starts from rest.
        slopes[0] = abs(rises[0]) > abs(rises[1]) ? rises[0] : 0
        self.slopes = slopes
    }

    var duration: Double { times[times.count - 1] }

    /// What is left of the way, from 1 at the tap to 0.
    func left(at time: Double) -> Double {
        guard time > 0 else { return 1 }
        guard time < duration else { return 0 }
        var low = 0, high = times.count - 1
        while high - low > 1 {
            let middle = (low + high) / 2
            if times[middle] <= time { low = middle } else { high = middle }
        }
        let step = times[high] - times[low], t = (time - times[low]) / step
        let t2 = t * t, t3 = t2 * t
        return (2 * t3 - 3 * t2 + 1) * values[low] + (t3 - 2 * t2 + t) * step * slopes[low]
            + (-2 * t3 + 3 * t2) * values[high] + (t3 - t2) * step * slopes[high]
    }
}

/// What the flying text has to be drawn with to be the text of the bubble.
struct SendFlightLook {
    var dynamicTypeSize: DynamicTypeSize
    var colorScheme: ColorScheme
    var legibilityWeight: LegibilityWeight?
}

@MainActor
final class SendFlightController: ObservableObject {
    /// The message in the air. Its row holds its place in the conversation and leaves the bubble out until it lands.
    @Published private(set) var message: UUID?
    /// When the last message was sent, on the display's clock; the earlier messages move up from the same moment.
    /// It is set anew when the first frame of a flight is ready: laying out a new page must not eat the start of the motion.
    private var startedAt: CFTimeInterval = 0
    private var tappedAt: CFTimeInterval = 0
    private var clockRuns = false

    let stage = StageView()
    weak var editor: UITextView?
    /// Hides the composer's hint and lets it come back later.
    var holdHint: (() -> Void)?

    private var text = ""
    private var look: SendFlightLook?
    private var source = CGPoint.zero
    private var fieldHeight: CGFloat = 0
    private var keyboardHeight: CGFloat = 0
    private weak var scroll: ChatScrollController?
    private var interaction = 0
    private var landing: (bubble: CGRect, probe: UIView)?
    /// Where the flight ends, as its animations know it.
    private var rest = CGPoint.zero
    /// How far from there it set out, as its animations know it.
    private var way = CGPoint.zero
    private var corrections = 0
    private var craft: UIView?
    /// Ends the picture of a long text at the lower edge of the field it leaves, which comes down with the keyboard.
    private var window: UIView?
    private var link: CADisplayLink?
    private var landed = false

    final class StageView: UIView {
        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            isAccessibilityElement = false
            backgroundColor = .clear
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    }

    /// Where the typed text begins, in its window. Nil while there is nothing to fly from.
    func sourceOrigin() -> CGPoint? {
        guard let editor, editor.window != nil, stage.window === editor.window, !editor.bounds.isEmpty else { return nil }
        // A long draft is scrolled in its field: the first line that shows is where the eye is.
        return editor.convert(editor.bounds.origin, to: nil)
    }

    /// A message was sent without a flight (by voice, or with less motion): the page still moves from this moment.
    func markSent() {
        if message == nil { startedAt = CACurrentMediaTime() }
    }

    func begin(message id: UUID, text: String, from origin: CGPoint, look: SendFlightLook, keyboard: CGFloat, scroll: ChatScrollController) {
        finish()
        self.text = text
        self.look = look
        self.scroll = scroll
        source = origin
        fieldHeight = editor?.bounds.height ?? 0
        keyboardHeight = keyboard
        interaction = scroll.interactionGeneration
        startedAt = CACurrentMediaTime()
        tappedAt = startedAt; clockRuns = false
        landed = false
        message = id
        holdHint?()
        let link = CADisplayLink(target: FrameTarget(controller: self), selector: #selector(FrameTarget.tick(_:)))
        let fastest = Float(min(120, max(60, stage.window?.windowScene?.screen.maximumFramesPerSecond ?? 60)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: min(80, fastest), maximum: fastest, preferred: fastest)
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    /// The row has been laid out: `bubble` is its bubble in `probe`'s coordinates. Called again whenever the page moves it.
    func land(_ id: UUID, bubble: CGRect, probe: UIView) {
        guard id == message else { return }
        landing = (bubble, probe)
        probeDidLayout()
    }

    func probeDidLayout() {
        guard message != nil, !landed, let landing, landing.probe.window != nil, stage.window != nil else { return }
        if craft == nil { build(landing.bubble.size) } else { followRestingPlace() }
    }

    /// Ends the flight where it is: the bubble shows in its row at once.
    func finish() {
        link?.invalidate(); link = nil
        window?.removeFromSuperview(); window = nil; craft = nil
        landing = nil; look = nil; text = ""
        if message != nil { message = nil }
    }

    private func build(_ size: CGSize) {
        guard let look, size.width > 32, size.height > 24,
              size.height <= max(stage.bounds.height, 1) * SendFlightTuning.tallestFlight else { return finish() }
        let textSize = CGSize(width: size.width - 2 * UserBubble.inset.width, height: size.height - 2 * UserBubble.inset.height)
        let renderer = ImageRenderer(content: UserBubble.text(text)
            .frame(width: textSize.width, height: textSize.height, alignment: .topLeading)
            .environment(\.dynamicTypeSize, look.dynamicTypeSize)
            .environment(\.colorScheme, look.colorScheme)
            .environment(\.legibilityWeight, look.legibilityWeight))
        renderer.scale = stage.window?.screen.scale ?? stage.traitCollection.displayScale
        guard let image = renderer.uiImage?.cgImage else { return finish() }

        let craft = UIView(frame: CGRect(origin: .zero, size: size))
        craft.isUserInteractionEnabled = false
        // Placed by its corner, which stands on a whole pixel; its middle may not.
        craft.layer.anchorPoint = .zero
        craft.frame = CGRect(origin: .zero, size: size)
        let bubble = CAShapeLayer()
        bubble.frame = craft.bounds
        bubble.path = UserBubble.shape.path(in: craft.bounds).cgPath
        bubble.fillColor = UIColor(CoveyColor.userBubble)
            .resolvedColor(with: UITraitCollection(userInterfaceStyle: look.colorScheme == .dark ? .dark : .light)).cgColor
        craft.layer.addSublayer(bubble)
        let words = CALayer()
        words.frame = CGRect(origin: CGPoint(x: UserBubble.inset.width, y: UserBubble.inset.height), size: textSize)
        words.contents = image
        words.contentsScale = renderer.scale
        words.contentsGravity = .topLeft
        craft.layer.addSublayer(words)
        let window = UIView(frame: CGRect(x: 0, y: 0, width: stage.bounds.width, height: 4000))
        window.isUserInteractionEnabled = false
        window.addSubview(craft)
        stage.addSubview(window)
        self.window = window
        self.craft = craft
        rest = restingPlace() ?? .zero
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        craft.frame.origin = rest
        way = wayToRest
        craft.layer.add(Self.motion("position.x", way.x, SendFlightTuning.across), forKey: Self.clockKey)
        craft.layer.add(Self.motion("position.y", way.y, SendFlightTuning.up), forKey: "up")
        if textSize.height > fieldHeight + 8 {
            window.clipsToBounds = true
            window.layer.anchorPoint = .zero
            window.layer.position = .zero
            let edge = stage.convert(source, from: nil).y + fieldHeight
            window.layer.add(Self.lowerEdge(edge, comingDown: max(0, keyboardHeight - SendFlightTuning.composerStop), of: window.bounds.height), forKey: "edge")
        }
        bubble.opacity = 1
        bubble.add(Self.bubbleArrival(), forKey: "arrival")
        CATransaction.commit()
    }

    /// Where the bubble will stand once the page has come to rest; the row itself may still be on its way there.
    private func restingPlace() -> CGPoint? {
        guard let landing, landing.probe.window != nil else { return nil }
        var place = landing.probe.convert(landing.bubble, to: stage).origin
        if let scroll, scroll.interactionGeneration == interaction { place.y -= scroll.travelToLatest }
        let scale = stage.window?.screen.scale ?? 3
        return CGPoint(x: (place.x * scale).rounded() / scale, y: (place.y * scale).rounded() / scale)
    }

    /// The page can still change under a flight (the title appears, the keyboard leaves, a finger takes the page):
    /// the end moves, and the part of the way already flown moves with it.
    private func followRestingPlace() {
        readClock()
        guard let craft, let place = restingPlace() else { return }
        rest = place
        // While a finger holds the page the bubble simply goes along with it.
        let free = scroll?.interactionGeneration == interaction
        let missing = free ? CGPoint(x: wayToRest.x - way.x, y: wayToRest.y - way.y) : .zero
        let origin = craft.frame.origin
        guard abs(origin.x - place.x) > 0.1 || abs(origin.y - place.y) > 0.1 || abs(missing.x) > 0.1 || abs(missing.y) > 0.1 else { return }
        way = CGPoint(x: way.x + missing.x, y: way.y + missing.y)
        corrections += 1
        let begin = clockRuns ? craft.layer.convertTime(startedAt + Self.firstPicture, from: nil) : 0
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        craft.frame.origin = place
        if abs(missing.x) > 0.1 { craft.layer.add(Self.motion("position.x", missing.x, SendFlightTuning.across, begin: begin), forKey: "x\(corrections)") }
        if abs(missing.y) > 0.1 { craft.layer.add(Self.motion("position.y", missing.y, SendFlightTuning.up, begin: begin), forKey: "y\(corrections)") }
        CATransaction.commit()
    }

    /// The moment the page and the flight count from. Until the first frame of a flight is out, nothing has started.
    var motionStart: CFTimeInterval {
        readClock()
        return message != nil && !clockRuns ? .infinity : startedAt
    }

    /// The render server stamps the animations when their first picture is on its way to the screen, which is after all the
    /// layout of the new page. The page and any later correction follow that same clock.
    private func readClock() {
        guard !clockRuns, let craft, let stamp = craft.layer.animation(forKey: Self.clockKey)?.beginTime, stamp > 0 else { return }
        startedAt = craft.layer.convertTime(stamp, to: nil) - Self.firstPicture
        clockRuns = true
    }

    private var wayToRest: CGPoint {
        let start = stage.convert(source, from: nil)
        return CGPoint(x: start.x - UserBubble.inset.width - rest.x, y: start.y - UserBubble.inset.height - rest.y)
    }

    private static let clockKey = "across"
    /// The first picture shown is the recording's first changed frame, not the text at rest.
    private static let firstPicture = SendFlightTuning.firstFrame / SendFlightTuning.frameRate

    /// `distance` shrinking to nothing on a recorded curve, added to where the layer stands. It is played by the system's
    /// render server, so a busy app (a new page being laid out, an answer coming in) cannot make it stutter.
    private static func motion(_ keyPath: String, _ distance: CGFloat, _ curve: SampledCurve, begin: CFTimeInterval = 0) -> CAAnimation {
        let length = curve.duration - firstPicture, count = Int((length * 240).rounded(.up))
        let animation = CAKeyframeAnimation(keyPath: keyPath)
        animation.values = (0...count).map { distance * curve.left(at: firstPicture + length * Double($0) / Double(count)) }
        animation.calculationMode = .linear
        animation.isAdditive = true
        return timed(animation, length, begin)
    }

    /// The field moves at the pace of the page, a frame behind.
    private static func lowerEdge(_ edge: CGFloat, comingDown distance: CGFloat, of whole: CGFloat) -> CAAnimation {
        let length = SendFlightTuning.up.duration - firstPicture, count = Int((length * 240).rounded(.up))
        let animation = CAKeyframeAnimation(keyPath: "bounds.size.height")
        animation.values = (0...count).map { step -> CGFloat in
            let time = length * Double(step) / Double(count) + firstPicture - 1 / SendFlightTuning.frameRate
            return edge + distance * (1 - SendFlightTuning.scroll.left(at: time)) - whole
        }
        animation.calculationMode = .linear
        animation.isAdditive = true
        return timed(animation, length, 0)
    }

    private static func bubbleArrival() -> CAAnimation {
        let delay = SendFlightTuning.bubbleDelay - firstPicture, length = delay + SendFlightTuning.bubbleFade
        let animation = CAKeyframeAnimation(keyPath: "opacity")
        let steps = 24, last = exp(-SendFlightTuning.bubbleFade / SendFlightTuning.bubblePace)
        animation.values = [0] + (0...steps).map { step -> Double in
            let left = exp(-SendFlightTuning.bubbleFade * Double(step) / Double(steps) / SendFlightTuning.bubblePace)
            return 1 - (left - last) / (1 - last)
        }
        animation.keyTimes = [0] + (0...steps).map { NSNumber(value: (delay + SendFlightTuning.bubbleFade * Double($0) / Double(steps)) / length) }
        return timed(animation, length, 0)
    }

    private static func timed(_ animation: CAAnimation, _ length: CFTimeInterval, _ begin: CFTimeInterval) -> CAAnimation {
        animation.duration = length
        animation.beginTime = begin
        animation.fillMode = .backwards
        animation.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        return animation
    }

    fileprivate func tick(_ link: CADisplayLink) {
        let now = link.targetTimestamp
        if landed { return finish() }
        guard let craft else {
            if now - tappedAt > SendFlightTuning.landingTimeout { finish() }
            return
        }
        readClock()
        followRestingPlace()
        guard clockRuns || now - tappedAt > SendFlightTuning.longestFlight else { return }
        let time = now - startedAt
        let arrived = time >= max(SendFlightTuning.up.duration, SendFlightTuning.across.duration, SendFlightTuning.bubbleDelay + SendFlightTuning.bubbleFade)
        let pageAtRest = scroll.map { $0.interactionGeneration != interaction || abs($0.travelToLatest) < 0.5 } ?? true
        if (arrived && pageAtRest) || time > SendFlightTuning.longestFlight {
            // The row draws its own bubble from here; the flown one stays over it for one more frame, so nothing blinks.
            landed = true
            message = nil
        }
    }

    private final class FrameTarget: NSObject {
        weak var controller: SendFlightController?
        init(controller: SendFlightController) { self.controller = controller }
        @MainActor @objc func tick(_ link: CADisplayLink) {
            guard let controller else { return link.invalidate() }
            controller.tick(link)
        }
    }
}

/// The look of a person's own message, shared by its row and by the copy that flies there.
enum UserBubble {
    static let inset = CGSize(width: 16, height: 13)
    /// Round on all four corners alike; one line of text makes it a capsule.
    static var shape: RoundedRectangle { RoundedRectangle(cornerRadius: 22, style: .continuous) }
    static func text(_ text: String) -> some View {
        Text(verbatim: text).font(.body).lineSpacing(4).foregroundStyle(CoveyColor.ink)
    }
}

/// The layer the flight is drawn on: above the conversation, below the composer it leaves from.
struct SendFlightStage: UIViewRepresentable {
    let controller: SendFlightController
    func makeUIView(context: Context) -> SendFlightController.StageView { controller.stage }
    func updateUIView(_ view: SendFlightController.StageView, context: Context) {}
}

struct SentBubble: Equatable {
    let id: UUID
    let bounds: Anchor<CGRect>
}

struct SentBubbleAnchor: PreferenceKey {
    static let defaultValue: SentBubble? = nil
    static func reduce(value: inout SentBubble?, nextValue: () -> SentBubble?) { value = value ?? nextValue() }
}

/// Tells the flight where its bubble is, each time the page is laid out.
struct SendFlightProbe: UIViewRepresentable {
    let controller: SendFlightController
    let message: UUID
    let bubble: CGRect

    func makeUIView(context: Context) -> ProbeView {
        let view = ProbeView()
        view.isUserInteractionEnabled = false; view.isAccessibilityElement = false
        view.controller = controller
        controller.land(message, bubble: bubble, probe: view)
        return view
    }
    func updateUIView(_ view: ProbeView, context: Context) {
        view.controller = controller
        controller.land(message, bubble: bubble, probe: view)
    }
    final class ProbeView: UIView {
        weak var controller: SendFlightController?
        override func layoutSubviews() { super.layoutSubviews(); controller?.probeDidLayout() }
        override func didMoveToWindow() { super.didMoveToWindow(); controller?.probeDidLayout() }
    }
}

/// The messages in a column. With a turn marked, the column is at least tall enough for that question to stand
/// at the top of the reading area with its answer below, which is where a sent message comes to rest.
struct TranscriptStack: Layout {
    var spacing: CGFloat
    /// The height of the reading area, or nil for a plain column.
    var turnHeight: CGFloat?

    struct Cache {
        var width: CGFloat?
        var sizes: [CGSize] = []
    }
    func makeCache(subviews: Subviews) -> Cache { Cache() }

    private func sizes(width: CGFloat?, subviews: Subviews, cache: inout Cache) -> [CGSize] {
        if cache.width == width, cache.sizes.count == subviews.count { return cache.sizes }
        let sizes = subviews.map { $0.sizeThatFits(ProposedViewSize(width: width, height: nil)) }
        cache.width = width; cache.sizes = sizes
        return sizes
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize {
        let sizes = sizes(width: proposal.width, subviews: subviews, cache: &cache)
        var height: CGFloat = 0, turn: CGFloat?
        for (index, size) in sizes.enumerated() {
            if subviews[index][TurnStart.self] { turn = height }
            height += size.height + (index < sizes.count - 1 ? spacing : 0)
        }
        if let turnHeight, let turn { height = max(height, turn + turnHeight) }
        return CGSize(width: proposal.width ?? sizes.map(\.width).max() ?? 0, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) {
        let sizes = sizes(width: bounds.width, subviews: subviews, cache: &cache)
        var y = bounds.minY
        for (index, subview) in subviews.enumerated() {
            let size = sizes[index]
            // The end of the conversation is the end of the column, below any room kept for the answer.
            if subview[TranscriptEnd.self] { y = max(y, bounds.maxY - size.height) }
            subview.place(at: CGPoint(x: bounds.minX, y: y), anchor: .topLeading, proposal: ProposedViewSize(width: bounds.width, height: size.height))
            y += size.height + spacing
        }
    }
}

struct TurnStart: LayoutValueKey { static let defaultValue = false }
struct TranscriptEnd: LayoutValueKey { static let defaultValue = false }

/// The waiting sign of a new answer comes a moment after the question has landed, growing from its leading edge.
struct ReplySignArrival: ViewModifier {
    let since: Date
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown: Bool

    init(since: Date) {
        self.since = since
        _shown = State(initialValue: Date().timeIntervalSince(since) >= SendFlightTuning.replySignDelay)
    }

    func body(content: Content) -> some View {
        content
            .scaleEffect(shown || reduceMotion ? 1 : 0.01, anchor: .leading)
            .opacity(shown ? 1 : 0)
            .task {
                guard !shown else { return }
                let wait = SendFlightTuning.replySignDelay - Date().timeIntervalSince(since)
                if wait > 0 { do { try await Task.sleep(for: .seconds(wait)) } catch { return } }
                withAnimation(reduceMotion ? nil : .easeOut(duration: SendFlightTuning.replySignGrowth)) { shown = true }
            }
    }
}
