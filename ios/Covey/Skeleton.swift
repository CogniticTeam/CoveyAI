import SwiftUI
import UIKit

/// Loading placeholders with one light passing over them.
///
/// The numbers are shared with Desktop (`packages/desktop/frontend/src/index.css`, "骨架屏流光"):
/// keep the two in step. The light is a single band that crosses the whole window, and every
/// placeholder shows the piece of it that lies over itself, so placeholders on the same screen
/// are lit by the same pass instead of each running its own.
///
/// The band is a Core Animation layer moved by the render server: the app draws nothing per
/// frame, and the animation is removed as soon as the placeholder leaves the window.
enum SkeletonLight {
    /// One pass and the rest before the next.
    static let period: CFTimeInterval = 2.4
    /// The part of `period` in which the band crosses the window.
    static let sweep: CFTimeInterval = 2.0
    /// Tangent of the band's 18° lean: lower placeholders are reached a little later.
    static let lean = CGFloat(tan(18 * Double.pi / 180))
    /// A placeholder that would be gone within this time is never shown.
    static let delay: Duration = .milliseconds(150)
    static let fade: TimeInterval = 0.16

    static func width(in track: CGFloat) -> CGFloat { min(420, max(160, track * 0.3)) }

    /// Only a little brighter than the fill, in light and in dark.
    static let glow = UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 1, alpha: 0.055) : UIColor(white: 1, alpha: 0.72) }
    static let fill = UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 0x2B / 255, alpha: 1) : UIColor(white: 0xF0 / 255, alpha: 1) }
}

/// One placeholder shape. Give it the size and corners of what it stands for.
struct Skeleton: View {
    var radius: CGFloat = 6
    /// For a placeholder outside a `SkeletonGroup`, such as a picture's frame: the fill is there at
    /// once, the light only after the load has lasted long enough to be worth showing.
    var waits = false
    @Environment(\.skeletonLit) private var lit
    @State private var waited = false

    var body: some View {
        SkeletonSurface(radius: radius, lit: lit && (waited || !waits))
            .accessibilityHidden(true)
            .task(id: waits) {
                guard waits, !waited else { return }
                try? await Task.sleep(for: SkeletonLight.delay)
                if !Task.isCancelled { waited = true }
            }
    }
}

/// The placeholders of one loading area. VoiceOver reads "Loading" once, and nothing is drawn
/// until the load has lasted long enough to be worth showing.
struct SkeletonGroup<Content: View>: View {
    private let label: String
    private let content: Content
    @State private var shown = false

    init(label: String = L10n.text("正在加载"), @ViewBuilder content: () -> Content) {
        self.label = label
        self.content = content()
    }

    var body: some View {
        content
            .environment(\.skeletonLit, shown)
            .opacity(shown ? 1 : 0)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(label)
            .accessibilityIdentifier("skeleton")
            // Where the page animates the change, the content fades in over the placeholders.
            .transition(.opacity)
            .task {
                try? await Task.sleep(for: SkeletonLight.delay)
                guard !Task.isCancelled else { return }
                withAnimation(.easeOut(duration: SkeletonLight.fade)) { shown = true }
            }
    }
}

/// A line of text, a title or a value: a short rounded bar.
struct SkeletonLine: View {
    var width: CGFloat? = nil
    var height: CGFloat = 14

    var body: some View {
        Skeleton(radius: height / 2).frame(width: width, height: height)
    }
}

private struct SkeletonLitKey: EnvironmentKey { static let defaultValue = true }
extension EnvironmentValues {
    /// False while a group still holds its placeholders back: no band runs for a load that may end at once.
    var skeletonLit: Bool {
        get { self[SkeletonLitKey.self] }
        set { self[SkeletonLitKey.self] = newValue }
    }
}

private struct SkeletonSurface: UIViewRepresentable {
    var radius: CGFloat
    var lit: Bool

    func makeUIView(context: Context) -> SkeletonLayerView { SkeletonLayerView() }
    func updateUIView(_ view: SkeletonLayerView, context: Context) {
        view.layer.cornerRadius = radius
        view.lit = lit
    }
}

/// The fill and, clipped to its shape, this placeholder's piece of the band.
final class SkeletonLayerView: UIView {
    private let beam = CAGradientLayer()
    /// What the running animation was made for; it is rebuilt only when this changes.
    private var running: [CGFloat]?
    var lit = true { didSet { if lit != oldValue { refresh() } } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        backgroundColor = SkeletonLight.fill
        layer.cornerCurve = .continuous
        layer.masksToBounds = true
        beam.startPoint = CGPoint(x: 0, y: 0.5)
        beam.endPoint = CGPoint(x: 1, y: 0.5)
        beam.setAffineTransform(CGAffineTransform(a: 1, b: 0, c: -SkeletonLight.lean, d: 1, tx: 0, ty: 0))
        beam.isHidden = true
        layer.addSublayer(beam)
        paint()
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: SkeletonLayerView, _) in view.paint() }
        let center = NotificationCenter.default
        // The system drops animations when the app leaves the screen; the band starts again on return.
        center.addObserver(self, selector: #selector(restart), name: UIApplication.willEnterForegroundNotification, object: nil)
        center.addObserver(self, selector: #selector(restart), name: UIAccessibility.reduceMotionStatusDidChangeNotification, object: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func didMoveToWindow() { super.didMoveToWindow(); refresh() }
    override func layoutSubviews() { super.layoutSubviews(); refresh() }

    private func paint() {
        let glow = SkeletonLight.glow.resolvedColor(with: traitCollection)
        beam.colors = [glow.withAlphaComponent(0).cgColor, glow.cgColor, glow.withAlphaComponent(0).cgColor]
    }

    @objc private func restart() { running = nil; refresh() }

    /// Starts, moves or removes the band. With Reduce Motion, off screen, or while a group holds
    /// its placeholders back there is no animation at all, only the still fill.
    private func refresh() {
        guard lit, let window, bounds.width > 0, bounds.height > 0, !UIAccessibility.isReduceMotionEnabled else {
            if running != nil || !beam.isHidden { beam.removeAllAnimations(); beam.isHidden = true; running = nil }
            return
        }
        let origin = convert(CGPoint.zero, to: window)
        // Where this placeholder sits on the band's way across the window.
        let offset = (origin.x + (origin.y + bounds.height / 2) * SkeletonLight.lean).rounded()
        let track = window.bounds.width, tall = window.bounds.height
        let key = [offset, track, tall, bounds.width, bounds.height]
        guard key != running else { return }
        running = key
        let width = SkeletonLight.width(in: track)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        beam.isHidden = false
        beam.bounds = CGRect(x: 0, y: 0, width: width, height: bounds.height * 1.8)
        beam.position = CGPoint(x: -offset - width / 2, y: bounds.midY)
        CATransaction.commit()
        let pass = CAKeyframeAnimation(keyPath: "position.x")
        let end = track + tall * SkeletonLight.lean - offset + width / 2
        pass.values = [beam.position.x, end, end]
        pass.keyTimes = [0, NSNumber(value: SkeletonLight.sweep / SkeletonLight.period), 1]
        // An even pace, as on Desktop.
        pass.timingFunctions = [CAMediaTimingFunction(name: .linear), CAMediaTimingFunction(name: .linear)]
        pass.duration = SkeletonLight.period
        pass.repeatCount = .infinity
        pass.isRemovedOnCompletion = false
        pass.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        // Every band started at a different moment; this puts them on one clock.
        let now = CACurrentMediaTime()
        pass.beginTime = beam.convertTime(now, from: nil) - now.truncatingRemainder(dividingBy: SkeletonLight.period)
        beam.add(pass, forKey: "skeleton-sweep")
    }
}
