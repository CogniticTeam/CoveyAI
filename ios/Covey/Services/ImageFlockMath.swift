import Foundation

/// The flock of a picture in the making: the birds of the website, small enough for a picture in a conversation.
/// Every bird has a place in each formation and the graphics card flies it there (ImageFlock.metal). The formations
/// follow each other in a ring, so the show has no end and no seam, however long a picture takes.
/// packages/desktop/frontend/src/lib/images/flock.ts has the same numbers: change both together.
enum ImageFlockMath {
    static let count = 1800
    /// Seconds a formation is held, and seconds the flock takes to the next one.
    static let hold = 2.3, turn = 2.1
    /// The first formation is left sooner: a short wait should already show a change.
    private static let lead = 1.2
    /// The formation shown still to people who asked for less motion: the Covey mark.
    static let mark = 2

    struct Shape { let move: Float; let size: Float; let light: Float; let zoom: Float }
    /// Scattered, geese in a V, the Covey mark, ribbons, a galaxy, a ring: and scattered again. `move` is place() in the shader.
    static let shapes = [
        Shape(move: 0, size: 0.23, light: 0.9, zoom: 1.12), Shape(move: 9, size: 0.3, light: 1, zoom: 0.8), Shape(move: 1, size: 0.19, light: 0.46, zoom: 1.5),
        Shape(move: 11, size: 0.21, light: 1, zoom: 1.45), Shape(move: 10, size: 0.17, light: 0.85, zoom: 1.02), Shape(move: 2, size: 0.22, light: 0.85, zoom: 1.05),
    ]

    /// The website's generator: the same numbers on every device.
    struct Random {
        private var state: UInt32
        init(_ seed: UInt32) { state = seed }
        mutating func next() -> Double { state = state &* 1_664_525 &+ 1_013_904_223; return Double(state) / 4_294_967_296 }
    }

    static func seeds() -> [Float] {
        var random = Random(20_261_223)
        return (0..<count * 4).map { _ in Float(random.next()) }
    }

    /// Where each bird goes in a formation: x, y, z for every bird.
    static func places(_ shape: Int) -> [Float] {
        var r = Random(20_261_223 &+ UInt32(shape) &* 7919)
        var points: [Float] = []
        points.reserveCapacity(count * 3)
        for _ in 0..<count { let p = point(shape, &r); points.append(Float(p.0)); points.append(Float(p.1)); points.append(Float(p.2)) }
        return points
    }

    private static let tau = Double.pi * 2
    private static func jitter(_ r: inout Random, _ p: (Double, Double, Double), _ by: Double) -> (Double, Double, Double) {
        let x = p.0 + (r.next() - 0.5) * by, y = p.1 + (r.next() - 0.5) * by, z = p.2 + (r.next() - 0.5) * by
        return (x, y, z)
    }
    private static func ball(_ r: inout Random, _ size: Double) -> (Double, Double, Double) {
        let y = 1 - 2 * r.next(), k = (1 - y * y).squareRoot(), t = r.next() * tau
        return (cos(t) * k * size, y * size, sin(t) * k * size)
    }

    // The order in which numbers are drawn is the one of flock.ts, or the two apps would place their birds differently.
    private static func point(_ shape: Int, _ r: inout Random) -> (Double, Double, Double) {
        switch shape {
        case 0:
            let u = r.next(), t = r.next() * tau, d = 3.5 + 10 * u.squareRoot(), y = (r.next() - 0.5) * (7 - d * 0.25) + 1.2 * sin(t * 2)
            return (d * cos(t), y, d * sin(t) * 0.75 - 1)
        case 1:
            let n = (r.next() * 3).rounded(.down), k = pow(r.next(), 0.8), side: Double = r.next() < 0.5 ? -1 : 1
            return jitter(&r, (side * k * 13 + (n - 1) * 1.2, 1.2 + k * 4.6 - n * 2.5, -k * 7 - n * 3), 0.9 + k * 0.9)
        case 2:
            // A disc with three waves left empty, like the mark. One bird in five stays outside and circles.
            if r.next() < 0.2 { let d = 7 + 9 * r.next(), t = r.next() * tau, z = (r.next() - 0.5) * 12; return (d * cos(t), d * sin(t) * 0.62, z) }
            let z = (r.next() - 0.5) * 0.8
            while true {
                let d = 45 * r.next().squareRoot(), t = r.next() * tau, x = d * cos(t), y = d * sin(t), u = 0.883 * x + 0.469 * y
                let v = 0.469 * x - 0.883 * y + 0.168 * u - 4.02 * sin(0.108 * u) + 1
                if min(abs(v), abs(v - 22), abs(v + 22)) > 4.2 { return (x * 0.07, y * 0.07, z) }
            }
        case 3:
            let n = (r.next() * 5).rounded(.down), x = (r.next() - 0.5) * 36, y = (n - 2) * 1.5 + (r.next() - 0.5) * 0.7
            return (x, y, -n * 1.6 + (r.next() - 0.5) * 1.2)
        case 4:
            if r.next() < 0.16 { let size = 1.5 * cbrt(r.next()); return ball(&r, size) }
            let k = r.next().squareRoot(), arm = (r.next() * 3).rounded(.down) * tau / 3
            let spread = r.next() + r.next() - 1, t = arm + k * 5.2 + spread * 0.55, d = 1 + k * 9.5, y = (r.next() - 0.5) * 0.9 * (1 - k)
            return (d * cos(t), y, d * sin(t))
        default:
            let u = r.next(), t = r.next() * tau, k = r.next() * tau, tube = 0.25 + 1.5 * u * u, d = 7.4 + tube * cos(k)
            return (d * cos(t) * 1.25, d * sin(t) * 0.78, tube * sin(k) * 1.6 - 1.5)
        }
    }

    struct Stage: Equatable { var from: Int; var to: Int; var mixing: Float; var size: Float; var light: Float; var zoom: Float }
    /// Which two formations the flock is between `time` seconds after the work began, and how far along.
    static func stage(_ time: Double) -> Stage {
        let cycle = hold + turn, at = max(0, time + (hold - lead)) / cycle, step = at.rounded(.down)
        let from = Int(step) % shapes.count, to = (from + 1) % shapes.count
        let mixing = max(0, min(1, ((at - step) * cycle - hold) / turn)), k = Float(mixing * mixing * (3 - 2 * mixing)), a = shapes[from], b = shapes[to]
        return Stage(from: from, to: to, mixing: Float(mixing), size: a.size + (b.size - a.size) * k, light: a.light + (b.light - a.light) * k, zoom: a.zoom + (b.zoom - a.zoom) * k)
    }
    static let still = Stage(from: mark, to: mark, mixing: 0, size: shapes[mark].size, light: shapes[mark].light, zoom: shapes[mark].zoom)

    /// How far back the camera stands for a picture of this shape (width / height).
    static func distance(ratio: Double, zoom: Double) -> Double { 15.5 / zoom / max(0.52, min(1, ratio / 1.25)) }

    /// The website's camera: `distance` back, turned a little. Sixteen numbers, column after column.
    static func view(ratio: Double, distance: Double, turnX: Double, turnY: Double) -> [Float] {
        let f = 1 / tan(0.42), near = 0.1, far = 90.0, a = cos(turnY), b = sin(turnY), c = cos(turnX), d = sin(turnX)
        let r: [Double] = [a, d * b, -c * b, 0, 0, c, d, 0, b, -d * a, c * a, 0, 0, 0, -distance, 1]
        let p: [Double] = [f / ratio, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0]
        var out = [Float](repeating: 0, count: 16)
        for i in 0..<4 { for j in 0..<4 { out[i * 4 + j] = Float(p[j] * r[i * 4] + p[4 + j] * r[i * 4 + 1] + p[8 + j] * r[i * 4 + 2] + p[12 + j] * r[i * 4 + 3]) } }
        return out
    }
}
