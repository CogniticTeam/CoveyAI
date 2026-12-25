import MetalKit
import SwiftUI

/// The flock in the place of a picture that is being made: scattered birds, geese in a V, the Covey mark, ribbons, a
/// galaxy, a ring, and round again. `since` is the start of the job and `start` the start of the work, so scrolling
/// away and back goes on where it was. The graphics card flies the birds; a frame costs this side a few numbers.
struct ImageFlock: View {
    var since: Date
    /// Nil while the job waits its turn: the birds stay scattered.
    var start: Date?
    /// Waiting, reconnecting or stopping: the flock is fainter.
    var quiet = false
    /// The picture is there: the flock flies apart.
    var leaving = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Group {
            if ImageFlockKit.shared != nil {
                Surface(since: since, start: start, quiet: quiet, leaving: leaving, still: reduceMotion)
            } else {
                // A device that gives out no graphics card keeps the dots it had.
                ImageDotField(since: since, flows: !quiet)
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private struct Surface: UIViewRepresentable {
        var since: Date, start: Date?, quiet: Bool, leaving: Bool, still: Bool
        func makeUIView(context: Context) -> ImageFlockView { ImageFlockView(kit: ImageFlockKit.shared!) }
        func updateUIView(_ view: ImageFlockView, context: Context) {
            view.since = since; view.start = start; view.quiet = quiet; view.leaving = leaving; view.still = still
            view.changed()
        }
    }
}

/// What every flock on screen shares: the birds' places in each formation, already on the graphics card.
final class ImageFlockKit {
    static let shared = ImageFlockKit()

    let device: MTLDevice
    let queue: MTLCommandQueue
    /// On a dark page the birds are light that adds up; on a light page they are ink that covers.
    let glow: MTLRenderPipelineState, ink: MTLRenderPipelineState
    let wings: MTLBuffer, seeds: MTLBuffer, places: [MTLBuffer]
    static let samples = 4

    private init?() {
        guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue(), let library = device.makeDefaultLibrary(),
              let vertex = library.makeFunction(name: "flock_vertex"), let fragment = library.makeFunction(name: "flock_fragment") else { return nil }
        func pipeline(adds: Bool) -> MTLRenderPipelineState? {
            let wanted = MTLRenderPipelineDescriptor()
            wanted.vertexFunction = vertex; wanted.fragmentFunction = fragment; wanted.rasterSampleCount = Self.samples
            let color = wanted.colorAttachments[0]!
            color.pixelFormat = .bgra8Unorm; color.isBlendingEnabled = true
            color.sourceRGBBlendFactor = .one; color.sourceAlphaBlendFactor = .one
            color.destinationRGBBlendFactor = adds ? .one : .oneMinusSourceAlpha; color.destinationAlphaBlendFactor = adds ? .one : .oneMinusSourceAlpha
            return try? device.makeRenderPipelineState(descriptor: wanted)
        }
        func buffer(_ numbers: [Float]) -> MTLBuffer? { device.makeBuffer(bytes: numbers, length: numbers.count * MemoryLayout<Float>.stride, options: .storageModeShared) }
        // Two wings of the mark's chevron, meeting along the body.
        let wing: (Float) -> [Float] = { side in [[0, 0], [0.27, 0], [0.77, 0.5], [0, 0], [0.77, 0.5], [0.5, 0.5]].flatMap { [Float($0[0]) - 0.3, Float($0[1]) * side, side] } }
        let places = ImageFlockMath.shapes.indices.compactMap { buffer(ImageFlockMath.places($0)) }
        guard let glow = pipeline(adds: true), let ink = pipeline(adds: false), let wings = buffer(wing(1) + wing(-1)), let seeds = buffer(ImageFlockMath.seeds()),
              places.count == ImageFlockMath.shapes.count else { return nil }
        self.device = device; self.queue = queue; self.glow = glow; self.ink = ink; self.wings = wings; self.seeds = seeds; self.places = places
    }
}

/// The layout of `FlockUniforms` in ImageFlock.metal.
private struct FlockUniforms {
    var view: simd_float4x4
    var time: Float, mixing: Float, size: Float, light: Float, burst: Float, far: Float, ink: Float, pad: Float = 0
    var kinds: SIMD2<Float>
}

final class ImageFlockView: MTKView, MTKViewDelegate {
    var since = Date(), start: Date?, quiet = false, leaving = false, still = false
    private let kit: ImageFlockKit
    private var strength: Float = 1, leftAt: CFTimeInterval?, drawnAt: CFTimeInterval = 0, away = false
    /// How long the flock takes to fly apart over an arriving picture: the time the picture takes to come into focus.
    private static let leave = 0.6

    init(kit: ImageFlockKit) {
        self.kit = kit
        super.init(frame: .zero, device: kit.device)
        colorPixelFormat = .bgra8Unorm; sampleCount = ImageFlockKit.samples; framebufferOnly = true
        isOpaque = false; backgroundColor = .clear; clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
        isUserInteractionEnabled = false
        // Birds do not need the 120 pictures a second the screen could show.
        preferredFramesPerSecond = 60
        delegate = self
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(left), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(returned), name: UIApplication.willEnterForegroundNotification, object: nil)
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: ImageFlockView, _) in view.changed() }
    }

    @available(*, unavailable) required init(coder: NSCoder) { fatalError() }

    @objc private func left() { away = true; changed() }
    @objc private func returned() { away = false; changed() }
    override func didMoveToWindow() { super.didMoveToWindow(); strength = quiet ? 0.45 : 1; changed() }

    /// Draws by itself only while it can be seen and may move. A still flock is drawn once, and again when something changes.
    func changed() {
        let runs = window != nil && !away && !still
        enableSetNeedsDisplay = !runs
        isPaused = !runs
        if !runs, window != nil, !away { setNeedsDisplay() }
    }

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) { if isPaused { setNeedsDisplay() } }

    func draw(in view: MTKView) {
        // Scrolled out of sight: nothing to draw.
        guard let window, drawableSize.width > 1, drawableSize.height > 1, convert(bounds, to: window).intersects(window.bounds) else { return }
        guard let pass = currentRenderPassDescriptor, let drawable = currentDrawable, let commands = kit.queue.makeCommandBuffer(),
              let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else { return }
        let clock = CACurrentMediaTime(), passed = drawnAt == 0 ? 0 : min(0.1, clock - drawnAt), now = Date()
        drawnAt = clock
        let wanted: Float = quiet ? 0.45 : 1
        strength = still ? wanted : strength + (wanted - strength) * Float(1 - exp(-passed / 0.22))
        if leaving, leftAt == nil { leftAt = clock }
        let going = still ? 0 : Float(leftAt.map { min(1, (clock - $0) / Self.leave) } ?? 0)
        let age = max(0, now.timeIntervalSince(since)), worked = start.map { max(0, now.timeIntervalSince($0)) } ?? 0
        let stage = still ? ImageFlockMath.still : ImageFlockMath.stage(worked), time = still ? 12 : age + 12
        let ratio = Double(drawableSize.width / drawableSize.height), distance = ImageFlockMath.distance(ratio: ratio, zoom: Double(stage.zoom))
        // The scene leans slowly from side to side, where the website leans to the pointer.
        let matrix = ImageFlockMath.view(ratio: ratio, distance: distance, turnX: 0.04, turnY: still ? 0 : sin(time * 0.21) * 0.14)
        let dark = traitCollection.userInterfaceStyle == .dark
        // Birds fly in from all sides when the job begins, and out again when the picture is there.
        let opening = still ? 0 : Float(pow(max(0, 1 - age / 1.9), 3) * 1.6)
        var uniforms = FlockUniforms(
            view: simd_float4x4(SIMD4(matrix[0], matrix[1], matrix[2], matrix[3]), SIMD4(matrix[4], matrix[5], matrix[6], matrix[7]),
                                SIMD4(matrix[8], matrix[9], matrix[10], matrix[11]), SIMD4(matrix[12], matrix[13], matrix[14], matrix[15])),
            // A picture in a conversation is small: fewer birds than on the website, each a little larger and brighter.
            time: Float(time), mixing: stage.mixing, size: stage.size * 1.2, light: stage.light * 1.9 * strength * (1 - going),
            burst: opening + going * going * 0.9, far: Float(distance), ink: dark ? 0 : 1,
            kinds: SIMD2(ImageFlockMath.shapes[stage.from].move, ImageFlockMath.shapes[stage.to].move))
        encoder.setRenderPipelineState(dark ? kit.glow : kit.ink)
        encoder.setVertexBuffer(kit.wings, offset: 0, index: 0)
        encoder.setVertexBuffer(kit.seeds, offset: 0, index: 1)
        encoder.setVertexBuffer(kit.places[stage.from], offset: 0, index: 2)
        encoder.setVertexBuffer(kit.places[stage.to], offset: 0, index: 3)
        encoder.setVertexBytes(&uniforms, length: MemoryLayout<FlockUniforms>.stride, index: 4)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 12, instanceCount: ImageFlockMath.count)
        encoder.endEncoding()
        commands.present(drawable)
        commands.commit()
    }
}
