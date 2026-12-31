import SwiftUI

/// The picture above the words of a reminder: one flock of dots that is always the same dots. From page to page they fly
/// from one shape into the next. packages/desktop/frontend/src/components/reminder/dots.ts draws the same shapes; change both.
enum ReminderShape { case wave, globe, apart, closed, pause, face, done }

struct ReminderDot {
    var x, y, size, ink: Double

    static let count = 260
    static let flight = 1.5
    private static let golden = Double.pi * (3 - 5.0.squareRoot())
    /// The same for every start, so that a dot keeps its way.
    fileprivate static func chance(_ i: Int, _ salt: Double) -> Double {
        let value = sin(Double(i) * 127.1 + salt * 311.7) * 43758.5453
        return value - value.rounded(.down)
    }
    fileprivate static func clamp(_ value: Double) -> Double { min(1, max(0, value)) }

    /// Where dot `i` is in a shape at `t` seconds. Both axes run from -1 to 1.
    static func place(_ shape: ReminderShape, _ i: Int, _ t: Double) -> ReminderDot {
        let n = Double(count), at = Double(i), full = 2 * Double.pi
        switch shape {
        case .wave:
            let row = Double(i % 5), x = -1.25 + 2.5 * Double(i / 5) / (n / 5 - 1)
            let swing = sin(x * 2.7 + t * 0.8 + row * 0.42) * 0.24 * cos(x * 0.9)
            return .init(x: x, y: (row - 2) * 0.13 + swing, size: 1.15 + 0.5 * sin(x * 2 + t * 0.6 + row),
                         ink: (1 - abs(x) / 1.3) * (0.95 - abs(row - 2) * 0.22))
        case .globe:
            let y = 1 - 2 * (at + 0.5) / n, r = (1 - y * y).squareRoot(), a = at * golden + t * 0.28
            let px = cos(a) * r, pz = sin(a) * r, tilt = 0.36, z = pz * cos(tilt) + y * sin(tilt)
            return .init(x: px * 0.84, y: (y * cos(tilt) - pz * sin(tilt)) * 0.84, size: 0.8 + 1.35 * (z + 1) / 2, ink: 0.12 + 0.85 * clamp((z + 0.5) / 1.5))
        case .apart:
            // Two places, and a way between them that breaks off in the middle.
            if i % 5 < 3 {
                let j = i / 5 * 3 + i % 5, left = j % 2 == 0, k = j / 2, inner = k < 26
                let turn = inner ? Double(k) / 26 : Double(k - 26) / 52, a = full * turn + t * (left ? 0.2 : -0.2), ring = inner ? 0.15 : 0.29
                return .init(x: (left ? -0.76 : 0.76) + cos(a) * ring, y: 0.16 + sin(a) * ring, size: 1.35, ink: left ? 0.42 : 0.95)
            }
            let way = (chance(i, 1) + t * 0.06).truncatingRemainder(dividingBy: 1), a = Double.pi * (1 - way)
            return .init(x: cos(a) * 0.76, y: -0.08 - sin(a) * 0.5, size: 1.2, ink: 0.8 * clamp((abs(way - 0.5) - 0.07) * 6) * clamp(way * 9) * clamp((1 - way) * 9))
        case .closed:
            if i < 191 {
                let a = full * (Double(i / 3) + Double(i % 3) / 2) / 64 + t * 0.1, r = (0.72 + Double(i % 3) * 0.055) * (1 + sin(t * 1.1) * 0.012)
                return .init(x: cos(a) * r, y: sin(a) * r, size: 1.35, ink: 0.9 - Double(i % 3) * 0.2)
            }
            let k = i - 191
            return .init(x: (Double(k / 3) / 22 - 0.5) * 0.8, y: Double(k % 3 - 1) * 0.062, size: 1.4, ink: 0.95)
        case .pause:
            let k = i / 2, column = Double(k % 5), row = Double(k / 5) / 25, edge = abs(column - 2) == 2 ? 0.92 : 1, beat = sin(t * 1.4 - row * 4)
            return .init(x: (i % 2 == 0 ? -0.31 : 0.31) + (column - 2) * 0.066, y: (row - 0.5) * 1.36 * edge, size: 1.35 + 0.25 * beat, ink: 0.55 + 0.4 * (0.5 + 0.5 * beat))
        case .face:
            // The corners of a viewfinder and the outline of nobody in particular.
            if i < 96 {
                let corner = i % 4, k = Double(i / 4) / 23
                let x = k < 0.5 ? 0.78 - 0.3 * (1 - k * 2) : 0.78, y = k < 0.5 ? 0.86 : 0.86 - 0.3 * (k * 2 - 1)
                return .init(x: corner % 2 == 1 ? x : -x, y: corner > 1 ? y : -y, size: 1.4, ink: 0.95)
            }
            let a = full * (at - 96) / (n - 96) * 2 + t * 0.12, inner = i % 2 == 1 ? 0.055 : 0
            return .init(x: cos(a) * (0.42 - inner), y: sin(a) * (0.56 - inner) - 0.02, size: 1.2, ink: 0.38 + 0.34 * (0.5 + 0.5 * sin(a * 2 - t * 1.6)))
        case .done:
            let width = (Double(i % 4) - 1.5) * 0.05, k = at / (n - 1) * 1.5, first = k < 0.5
            let x = first ? -0.56 + k * 0.72 : -0.2 + (k - 0.5) * 0.82, y = first ? 0.02 + k * 0.8 : 0.42 - (k - 0.5) * 0.9
            return .init(x: x + width * 0.7, y: y + (first ? -width : width) * 0.7, size: 1.45, ink: 0.95)
        }
    }
}

/// Dots on their way from where they were to a shape. Changing the shape in flight goes on from where they are.
private final class ReminderFlight {
    private var from: [ReminderDot]?
    private var current: [ReminderDot] = []
    private var shape: ReminderShape?
    private var began = 0.0

    func dots(_ next: ReminderShape, now: Double) -> [ReminderDot] {
        if shape != next { from = shape == nil ? nil : current; shape = next; began = now }
        let since = now - began
        if since > ReminderDot.flight + 0.5 { from = nil }
        current = (0..<ReminderDot.count).map { i in
            let to = ReminderDot.place(next, i, now)
            guard let a = from?[i] else { return to }
            let raw = ReminderDot.clamp((since - ReminderDot.chance(i, 2) * 0.5) / ReminderDot.flight)
            let k = raw < 0.5 ? 4 * raw * raw * raw : 1 - pow(-2 * raw + 2, 3) / 2
            let lift = sin(Double.pi * k), turn = (ReminderDot.chance(i, 3) - 0.5) * 2, dx = to.x - a.x, dy = to.y - a.y
            return .init(x: a.x + dx * k - dy * lift * 0.28 * turn, y: a.y + dy * k + dx * lift * 0.28 * turn - lift * 0.1,
                         size: a.size + (to.size - a.size) * k, ink: a.ink + (to.ink - a.ink) * k)
        }
        return current
    }
}

/// Decoration only. Stands still with reduced motion.
struct ReminderDots: View {
    let shape: ReminderShape
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var flight = ReminderFlight()
    @State private var start = Date.now

    var body: some View {
        Group {
            if reduceMotion {
                Canvas { context, size in draw((0..<ReminderDot.count).map { ReminderDot.place(shape, $0, 0) }, context, size) }
                    .id(shape).transition(.opacity)
            } else {
                TimelineView(.animation(minimumInterval: 1 / 60)) { time in
                    Canvas { context, size in draw(flight.dots(shape, now: time.date.timeIntervalSince(start)), context, size) }
                }
            }
        }
        .accessibilityHidden(true)
    }

    private func draw(_ dots: [ReminderDot], _ context: GraphicsContext, _ size: CGSize) {
        let side = min(size.width, size.height)
        for dot in dots where dot.ink > 0.01 {
            let r = max(0.4, dot.size * side / 270)
            let center = CGPoint(x: size.width / 2 + dot.x * side * 0.46, y: size.height / 2 + dot.y * side * 0.46)
            context.fill(Path(ellipseIn: CGRect(x: center.x - r, y: center.y - r, width: r * 2, height: r * 2)), with: .color(CoveyColor.ink.opacity(min(1, dot.ink))))
        }
    }
}

/// The words come up one after another: a little rise, out of a blur. The text keeps its layout, selection order and VoiceOver.
struct RisingWords: TextRenderer, Animatable {
    /// 0 is nothing, 1 is everything.
    var share: Double
    var animatableData: Double { get { share } set { share = newValue } }

    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        guard share < 1 else { for line in layout { context.draw(line) }; return }
        let slices = layout.flatMap { $0 }.flatMap { $0 }, span = 0.36
        for (index, slice) in slices.enumerated() {
            let begins = (1 - span) * Double(index) / Double(max(1, slices.count - 1)), raw = min(1, max(0, (share - begins) / span)), k = 1 - pow(1 - raw, 3)
            guard k > 0 else { continue }
            var copy = context
            copy.opacity = k
            copy.translateBy(x: 0, y: (1 - k) * 12)
            if k < 0.98 { copy.addFilter(.blur(radius: (1 - k) * 7)) }
            copy.draw(slice, options: .disablesSubpixelQuantization)
        }
    }
}
