import SwiftUI
import UIKit

struct ComposerSlot: LayoutValueKey {
    enum Control { case leading, editor, thinking, dictation, action, unspecified }
    static let defaultValue: Control = .unspecified
}

struct ComposerSurface: ViewModifier {
    var expanded = false

    func body(content: Content) -> some View {
        content.background {
            Color.clear
                .glassEffect(.regular, in: RoundedRectangle(cornerRadius: expanded ? 20 : 23, style: .continuous))
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }
}

/// Shows its content over the last part of an animation, and hides it over the first part of the way back.
struct LateReveal: ViewModifier, Animatable {
    var progress: Double
    nonisolated var animatableData: Double { get { progress } set { progress = newValue } }

    func body(content: Content) -> some View { content.opacity(min(1, max(0, (progress - 0.6) / 0.4))) }
}

struct ComposerButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.68 : 1)
    }
}

/// Quiet ring shown while speech is turned into text.
struct ComposerSpinner: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Turns with every frame of the display. The same turn a second as before, which SwiftUI's own clock showed at 60 frames.
    @StateObject private var clock = DisplayClock()
    var body: some View {
        let _ = clock.frame
        Circle().trim(from: 0, to: 0.62)
            .stroke(AngularGradient(colors: [CoveyColor.stone.opacity(0), CoveyColor.stone], center: .center, startAngle: .zero, endAngle: .degrees(223)),
                    style: StrokeStyle(lineWidth: 2, lineCap: .round))
            .rotationEffect(.degrees(Date().timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1) * 360))
            .frame(width: 16.33, height: 16.33)
            .frame(width: 32, height: 32)
            .background(CoveyColor.selection.opacity(0.5), in: Circle())
            .onChange(of: reduceMotion, initial: true) { _, still in clock.run(!still) }
            .onDisappear { clock.run(false) }
    }
}

struct DictationMeter: View {
    /// Observed here and not by the page, which then has nothing to work out while someone speaks.
    @ObservedObject var meter: VoiceMeter
    let listening: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dictationShown) private var shown
    @StateObject private var clock = DisplayClock()

    var body: some View {
        let moving = listening && !reduceMotion
        let bars = meter.bars, started = meter.started, stopped = meter.stopped
        let _ = clock.frame
        Canvas { context, size in
            let pitch: CGFloat = 6, dot: CGFloat = 3.33
            let interval = MobileVoiceController.waveformInterval
            // A bar comes in a moment after its fifth of a second ends, so its height is known before it shows.
            var time = max(0, (listening ? CACurrentMediaTime() : stopped ?? CACurrentMediaTime()) - started - 0.05)
            if reduceMotion { time = (time / interval).rounded(.down) * interval }
            // The whole row moves left at one steady pace, the dots of what is not recorded yet with it.
            let head = time / interval
            let last = Int(head.rounded(.up))
            let first = Int((head - size.width / pitch).rounded(.down)) - 1
            for bar in first...last {
                let recorded = bar >= 0
                let value = bars.indices.contains(bar) ? bars[bar] : 0
                let height = dot + min(1, max(0, value)) * (size.height - dot)
                let rect = CGRect(x: size.width + pitch / 2 - (head - Double(bar + 1)) * pitch - dot / 2,
                                  y: (size.height - height) / 2, width: dot, height: height)
                context.fill(Path(roundedRect: rect, cornerRadius: dot / 2),
                             with: .color(recorded ? CoveyColor.stone : CoveyColor.stone.opacity(0.35)))
            }
        }
        .frame(height: 24)
        .clipped()
        .blur(radius: shown ? 0 : 6)
        .mask {
            HStack(spacing: 0) {
                LinearGradient(colors: [.clear, .black], startPoint: .leading, endPoint: .trailing).frame(width: 10)
                Color.black
                LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing).frame(width: 6)
            }
        }
        .allowsHitTesting(false)
        .accessibilityLabel(L10n.text("语音转文字"))
        .accessibilityValue(meter.transcript)
        .onChange(of: moving, initial: true) { _, moving in clock.run(moving) }
        .onChange(of: listening) { _, listening in if !listening { meter.freeze() } }
        .onDisappear { clock.run(false) }
    }
}

/// A composer control that gives way to the recording bar. It fades at the recording bar's pace and not at the composer's,
/// which is slower. The microphone slides to where the stop button comes in.
struct GivesWayToDictation: ViewModifier {
    let hidden: Bool
    var slides: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.layoutDirection) private var direction

    static func motion(_ reduceMotion: Bool) -> Animation? { reduceMotion ? nil : .easeInOut(duration: 0.2) }

    func body(content: Content) -> some View {
        content
            .animation(Self.motion(reduceMotion)) { view in
                view.opacity(hidden ? 0 : 1)
                    .offset(x: hidden && !reduceMotion ? (direction == .rightToLeft ? slides : -slides) : 0)
            }
            .allowsHitTesting(!hidden)
            .accessibilityHidden(hidden)
    }
}

/// The cross of the recording bar. It comes in standing as the plus sign that fades under it, and turns the eighth of a circle
/// that makes it a cross: the two read as one sign turning. The plus sign itself stays still; its menu does not turn about its middle.
struct DictationCross: View {
    @Environment(\.dictationShown) private var shown
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        CoveyGlyph(name: .close).rotationEffect(.degrees(shown || reduceMotion ? 0 : -45))
    }
}

/// How the recording bar comes and goes: it fades, and while it does the parts inside it know which way it is going.
/// The cross turns out of the plus sign and back into it, and the waveform blurs as it leaves.
struct DictationTransition: Transition {
    func body(content: Content, phase: TransitionPhase) -> some View {
        content.opacity(phase.isIdentity ? 1 : 0).environment(\.dictationShown, phase.isIdentity)
    }
}

extension EnvironmentValues {
    @Entry var dictationShown = true
}

/// Has a view drawn again with every frame of the display, at the display's best rate: 120 a second on an iPhone Pro.
/// SwiftUI's own animation clock is given 60.
@MainActor
final class DisplayClock: ObservableObject {
    private(set) var frame: CFTimeInterval = 0
    private var link: CADisplayLink?

    func run(_ running: Bool) {
        guard running != (link != nil) else { return }
        guard running else { link?.invalidate(); link = nil; return }
        let link = CADisplayLink(target: Tick(self), selector: #selector(Tick.tick(_:)))
        let best = Float(max(60, UIScreen.main.maximumFramesPerSecond))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: min(80, best), maximum: best, preferred: best)
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    /// Asks the display for its best rate for a moment, for a transition that SwiftUI animates and would get 60 frames for:
    /// the composer changing into the recording bar and back. Nothing is drawn by this; it only sets the pace.
    static func quicken(for seconds: Double = 0.8) {
        pace?.invalidate()
        let link = CADisplayLink(target: Pace.shared, selector: #selector(Pace.tick(_:)))
        let best = Float(max(60, UIScreen.main.maximumFramesPerSecond))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: min(80, best), maximum: best, preferred: best)
        link.add(to: .main, forMode: .common)
        pace = link
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { if pace === link { link.invalidate(); pace = nil } }
    }
    private static var pace: CADisplayLink?
    private final class Pace: NSObject {
        static let shared = Pace()
        @objc func tick(_ link: CADisplayLink) {}
    }

    /// The link keeps its target alive, so the target only knows the clock weakly and stops with it.
    private final class Tick: NSObject {
        weak var clock: DisplayClock?
        init(_ clock: DisplayClock) { self.clock = clock }
        @MainActor @objc func tick(_ link: CADisplayLink) {
            guard let clock else { link.invalidate(); return }
            clock.objectWillChange.send()
            clock.frame = link.targetTimestamp
        }
    }
}

/// Keeps a single native text editor mounted while it moves above the controls.
struct ComposerControlsLayout: Layout {
    var expansion: CGFloat
    let showsPrimaryAction: Bool
    /// Width of the hint while nothing is typed; the resting editor shrinks to it and sits in the middle.
    var hintWidth: CGFloat? = nil
    private let side: CGFloat = 1
    private let button: CGFloat = 44
    private let pitch: CGFloat = 45
    static let restingHeight: CGFloat = 46

    var animatableData: CGFloat {
        get { expansion }
        set { expansion = newValue }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.replacingUnspecifiedDimensions().width
        let editor = subviews.first { $0[ComposerSlot.self] == .editor }
        let metrics = metrics(width: width, editor: editor)
        let compact = Self.compactHeight(editorHeight: metrics.height)
        let expanded = 18 + max(20, metrics.height) + 51
        return CGSize(width: width, height: compact + (expanded - compact) * expansion)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let editor = subviews.first { $0[ComposerSlot.self] == .editor }
        let metrics = metrics(width: bounds.width, editor: editor)
        let controlY = bounds.maxY - side - button
        let lastButton = bounds.maxX - side - button
        let microphoneX = showsPrimaryAction ? lastButton - pitch : lastButton
        let square = ProposedViewSize(width: button, height: button)
        for view in subviews {
            switch view[ComposerSlot.self] {
            case .leading:
                view.place(at: CGPoint(x: bounds.minX + side, y: controlY), anchor: .topLeading, proposal: square)
            case .editor:
                view.place(at: CGPoint(x: bounds.minX + metrics.x, y: bounds.minY + metrics.y), anchor: .topLeading,
                           proposal: ProposedViewSize(width: metrics.width, height: metrics.height))
            case .thinking:
                let x = bounds.minX + 56
                view.place(at: CGPoint(x: x, y: controlY), anchor: .topLeading,
                           proposal: ProposedViewSize(width: max(button, microphoneX - x - 8), height: button))
            case .dictation: view.place(at: CGPoint(x: microphoneX, y: controlY), anchor: .topLeading, proposal: square)
            case .action: view.place(at: CGPoint(x: lastButton, y: controlY), anchor: .topLeading, proposal: square)
            case .unspecified: break
            }
        }
    }

    /// Whether text needs more than the one line it has beside the buttons. `width` is the resting composer's,
    /// so the answer does not change with the composer's own size.
    static func wraps(_ text: String, width: CGFloat) -> Bool {
        guard width > 0, !text.isEmpty else { return false }
        // Enough to fill the widest line; a long text is not measured whole on every update.
        let start = text.prefix(600)
        if start.contains(where: \.isNewline) { return true }
        return (String(start) as NSString).size(withAttributes: [.font: UIFont.preferredFont(forTextStyle: .body)]).width > width - 146
    }

    static func compactHeight(editorHeight: CGFloat) -> CGFloat { max(restingHeight, editorHeight + 12) }

    private func metrics(width: CGFloat, editor: LayoutSubview?) -> (x: CGFloat, y: CGFloat, width: CGFloat, height: CGFloat) {
        let left: CGFloat = 49
        let available = max(1, width - left - (showsPrimaryAction ? 49 + pitch : 49))
        let compactWidth = hintWidth.map { min(available, $0) } ?? available
        let compactX = hintWidth == nil || compactWidth == available ? left : (width - compactWidth) / 2 + 1
        let expandedWidth = max(1, width - 32)
        // The hint keeps its size while it slides; typed text reflows to the wider field.
        let editorWidth = compactWidth + (expandedWidth - compactWidth) * expansion
        let height = editor?.sizeThatFits(ProposedViewSize(width: editorWidth, height: nil)).height ?? 20
        // Accessibility text sizes grow the single-line composer instead of clipping it.
        let compact = Self.compactHeight(editorHeight: height)
        let compactY = (compact - height) / 2 - 0.67
        return (compactX + (16 - compactX) * expansion, compactY + (18 - compactY) * expansion, editorWidth, height)
    }
}

/// The keyboard moves on a spring that its notification only names by number. UIKit knows the number, so
/// it is asked for the spring itself; everything in the composer then moves as one piece with the keyboard.
@MainActor
enum KeyboardMotion {
    private static var known: [String: Animation] = [:]

    /// The motion of the keyboard change a notification announces.
    static func animation(for notification: Notification, in window: UIWindow?) -> Animation {
        let duration = (notification.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? NSNumber)?.doubleValue ?? 0.25
        let curve = (notification.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? NSNumber)?.intValue
        return animation(duration: duration.isFinite && duration > 0 ? duration : 0.25, curve: curve ?? UIView.AnimationCurve.easeInOut.rawValue, in: window)
    }

    static func animation(duration: Double, curve: Int, in window: UIWindow?) -> Animation {
        let key = "\(duration)|\(curve)"
        if let animation = known[key] { return animation }
        guard let window else { return .easeInOut(duration: duration) }
        let probe = UIView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
        probe.isHidden = true
        window.addSubview(probe)
        defer { probe.removeFromSuperview() }
        UIView.animate(withDuration: duration, delay: 0, options: UIView.AnimationOptions(rawValue: UInt(curve) << 16)) { probe.center.y += 100 }
        let animation: Animation
        switch probe.layer.animation(forKey: "position") {
        case let spring as CASpringAnimation:
            animation = .interpolatingSpring(mass: spring.mass, stiffness: spring.stiffness, damping: spring.damping, initialVelocity: spring.initialVelocity)
        case let basic?:
            var a: [Float] = [0, 0], b: [Float] = [0, 0]
            (basic.timingFunction ?? CAMediaTimingFunction(name: .easeInEaseOut)).getControlPoint(at: 1, values: &a)
            (basic.timingFunction ?? CAMediaTimingFunction(name: .easeInEaseOut)).getControlPoint(at: 2, values: &b)
            animation = .timingCurve(Double(a[0]), Double(a[1]), Double(b[0]), Double(b[1]), duration: duration)
        case nil:
            return .easeInOut(duration: duration)
        }
        known[key] = animation
        return animation
    }
}
