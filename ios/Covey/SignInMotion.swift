import SwiftUI

/// Motion of the sign-in pages. One mark lives through all of them: it rises from where the launch logo stood, shrinks
/// into the next page's header, and in the end lands on the mark of the home page. Its three waves never stop; they
/// drift while nothing happens, run while Covey waits for an answer, and every change of page gives them a push.
/// What leaves goes first and quickly, what arrives follows in reading order. Nothing here delays a tap.
enum SignInMotion {
    static let travel = Animation.spring(response: 0.52, dampingFraction: 0.86)
    static let rise = Animation.spring(response: 0.85, dampingFraction: 0.84)
    static let leave = Animation.easeOut(duration: 0.16)
    static let cover = Animation.easeInOut(duration: 0.3)
    /// From the signed-in answer to the home page standing alone.
    static let exit = 0.62
}

/// Where the waves of the mark are. Speeds are in wave lengths a second and change smoothly, so the mark can be drawn
/// in two places at once, or handed from one to the other, without a jump.
@MainActor
final class MarkFlow: ObservableObject {
    static let shared = MarkFlow()
    private static let drift = 0.05, run = 0.75, impulse = 1.15, settling = 0.5
    private var phase = 0.0, speed = drift, target = drift, since = Date()
    /// The phase it comes to rest at, a whole number: there the mark is the logo again.
    private var rest: Double?

    /// In window coordinates. Not published: only read when a flight begins.
    var entryFrame = CGRect.zero

    func phase(at date: Date) -> Double {
        let t = max(0, date.timeIntervalSince(since))
        if let rest { return rest + (phase - rest) * pow(1 - min(1, t / 0.5), 3) }
        return phase + target * t + (speed - target) * Self.settling * (1 - exp(-t / Self.settling))
    }

    /// From the logo at rest, as the launch screen shows it.
    func start() { phase = 0; speed = 0; target = Self.run; rest = nil; since = Date() }
    func push() { change(speed: Self.impulse) }
    func wait(_ waiting: Bool) { change(target: waiting ? Self.run : Self.drift) }
    /// Runs out into the logo.
    func settle() {
        change()
        rest = (phase + 0.3).rounded(.up)
    }

    private func change(speed newSpeed: Double? = nil, target newTarget: Double? = nil) {
        let now = Date(), t = max(0, now.timeIntervalSince(since))
        let current = target + (speed - target) * exp(-t / Self.settling)
        phase = phase(at: now).truncatingRemainder(dividingBy: 1)
        rest = nil
        speed = max(newSpeed ?? current, current)
        if let newTarget { target = newTarget }
        since = now
    }
}

/// The mark on the home page, where the one of the opening or of the sign-in pages lands. It stays hidden until then,
/// and the greeting under it comes in while the mark is on its way.
@MainActor
final class HomeMark: ObservableObject {
    static let shared = HomeMark()
    @Published private(set) var awaited = false
    @Published private(set) var greets = true
    /// In window coordinates, while the home page shows it.
    var frame: CGRect?

    func expect() { awaited = true; greets = false }
    func approach() { greets = true }
    func land() { awaited = false; greets = true }
}

/// Covey's mark with moving waves. The numbers are the ones the logo was drawn with: a disc of 45 in a square of 96,
/// cut by three lines of 6 that are turned by 28 degrees. At phase 0 it is the logo itself.
struct FlowingMark: View {
    let flow: MarkFlow
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(paused: reduceMotion)) { timeline in
            let phase = reduceMotion ? 0 : flow.phase(at: timeline.date)
            Canvas { context, size in Self.draw(&context, size: size, phase: phase) }
        }
        .foregroundStyle(CoveyColor.mark)
        .accessibilityHidden(true)
    }

    private static func draw(_ context: inout GraphicsContext, size: CGSize, phase: Double) {
        let scale = min(size.width, size.height) / 96
        context.translateBy(x: size.width / 2, y: size.height / 2)
        context.scaleBy(x: scale, y: scale)
        context.fill(Path(ellipseIn: CGRect(x: -45, y: -45, width: 90, height: 90)), with: .foreground)
        context.blendMode = .destinationOut
        context.rotate(by: .degrees(-28))
        for height in [-21.0, 1, 23] { context.stroke(wave(at: height, phase: phase), with: .color(.black), lineWidth: 6) }
    }

    /// One wave is 124 long and ends 28.8 higher than it began, level at both ends, so copies of it join without a seam.
    private static func wave(at height: Double, phase: Double) -> Path {
        let k = 12.0, length = 124.0, climb = 28.8, shift = phase - phase.rounded(.down)
        return Path { path in
            for copy in -1...0 {
                let x = -62 + (Double(copy) + shift) * length, y = height - (Double(copy) + shift) * climb
                if copy == -1 { path.move(to: CGPoint(x: x, y: y + k)) }
                path.addCurve(to: CGPoint(x: x + 62, y: y - k * 0.2),
                              control1: CGPoint(x: x + 32, y: y + k), control2: CGPoint(x: x + 42, y: y - k))
                path.addCurve(to: CGPoint(x: x + 124, y: y - k * 1.4),
                              control1: CGPoint(x: x + 82, y: y + k * 0.6), control2: CGPoint(x: x + 92, y: y - k * 1.4))
            }
        }
    }
}

/// The name under the mark: its letters rise into place one after the other.
struct RisingLetters: TextRenderer, Animatable {
    var progress: Double
    var animatableData: Double {
        get { progress }
        set { progress = newValue }
    }

    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        let letters = layout.flatMap { $0 }.flatMap { $0 }
        let step = 0.1, span = 1 - step * Double(max(0, letters.count - 1))
        for (index, letter) in letters.enumerated() {
            let part = min(1, max(0, (progress - Double(index) * step) / span)), eased = 1 - pow(1 - part, 3)
            var copy = context
            copy.opacity = eased
            if eased < 1 {
                copy.translateBy(x: 0, y: (1 - eased) * letter.typographicBounds.rect.height * 0.4)
                copy.addFilter(.blur(radius: (1 - eased) * 5))
            }
            copy.draw(letter)
        }
    }
}

// MARK: Arriving in reading order

/// Which way the pages are moving, for the side new content comes from.
enum SignInDirection {
    case up, forward, back
    var offset: CGSize {
        switch self {
        case .up: CGSize(width: 0, height: 22)
        case .forward: CGSize(width: 26, height: 0)
        case .back: CGSize(width: -26, height: 0)
        }
    }
}

struct SignInArrival: Equatable {
    var shown = true
    var offset = CGSize.zero
    var delay = 0.0
}

private struct SignInArrivalKey: EnvironmentKey { static let defaultValue = SignInArrival() }

extension EnvironmentValues {
    var signInArrival: SignInArrival {
        get { self[SignInArrivalKey.self] }
        set { self[SignInArrivalKey.self] = newValue }
    }
}

private struct ArrivesInOrder: ViewModifier {
    @Environment(\.signInArrival) private var arrival
    let order: Int

    func body(content: Content) -> some View {
        content
            .opacity(arrival.shown ? 1 : 0)
            .offset(arrival.shown ? .zero : arrival.offset)
            .animation(arrival.shown ? .spring(response: 0.5, dampingFraction: 0.88).delay(arrival.delay + Double(order) * 0.035)
                                     : SignInMotion.leave, value: arrival.shown)
    }
}

extension View {
    /// Its place in the order in which a sign-in page's content arrives.
    func arrives(_ order: Int) -> some View { modifier(ArrivesInOrder(order: order)) }
}

/// A page whose content arrives when the page appears.
struct ArrivingPage<Content: View>: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown = false
    let direction: SignInDirection
    @ViewBuilder let content: () -> Content

    var body: some View {
        content()
            .environment(\.signInArrival, SignInArrival(shown: shown || reduceMotion, offset: direction.offset, delay: 0.05))
            .onAppear { shown = true }
    }
}

// MARK: The travelling mark

struct MarkPlace {
    let bounds: Anchor<CGRect>
    /// Pages without the mark still say where it goes to disappear.
    let visible: Bool
}

struct MarkPlaceKey: PreferenceKey {
    static var defaultValue: [String: MarkPlace] { [:] }
    static func reduce(value: inout [String: MarkPlace], nextValue: () -> [String: MarkPlace]) {
        value.merge(nextValue()) { _, new in new }
    }
}

extension View {
    /// The mark of `page` belongs here. The mark itself is drawn once, above all pages.
    func markPlace(_ page: String, visible: Bool = true) -> some View {
        anchorPreference(key: MarkPlaceKey.self, value: .bounds) { [page: MarkPlace(bounds: $0, visible: visible)] }
    }
}
