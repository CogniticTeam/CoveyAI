import CoreImage
import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

/// Present over both Duo panes without taking focus from the native text view.
struct ThinkingPresentation: UIViewRepresentable {
    let presented: Bool
    var modelName = ""
    var keyboardBounds: CGRect? = nil
    let steps: [ComposerThinkingStep]
    let selected: Int
    let choose: (Int) -> Void
    var chooseModel: () -> Void = {}
    let dismiss: () -> Void
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.layoutDirection) private var direction

    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.isUserInteractionEnabled = false
        view.accessibilityElementsHidden = true
        return view
    }

    func updateUIView(_ anchor: UIView, context: Context) {
        let coordinator = context.coordinator
        guard presented, !steps.isEmpty, let source = anchor.window, let scene = source.windowScene else {
            coordinator.close(animated: !reduceMotion)
            return
        }
        let point = anchor.convert(CGPoint(x: anchor.bounds.midX, y: anchor.bounds.midY), to: source)
        if coordinator.backdrop == nil { coordinator.backdrop = FocusBand.capture(source, focusY: point.y) }
        let editor = Coordinator.focusedEditor(in: source)
        let keyboardFrame = keyboardBounds ?? source.keyboardLayoutGuide.layoutFrame
        let keyboardTop = editor != nil && keyboardFrame.height > 60 ? keyboardFrame.minY : nil
        let overlay = ThinkingOverlay(modelName: modelName, steps: steps, selected: selected, origin: point, backdrop: coordinator.backdrop,
                                      keyboardTop: keyboardTop, reduceMotion: reduceMotion, direction: direction,
                                      choose: choose, chooseModel: chooseModel, dismiss: dismiss)
        if let controller = coordinator.controller {
            controller.rootView = overlay
        } else {
            let window = OverlayWindow(windowScene: scene)
            window.frame = source.frame
            window.backgroundColor = .clear
            window.isOpaque = false
            let highest = scene.windows.filter { !$0.isHidden }.map(\.windowLevel.rawValue).max() ?? 0
            window.windowLevel = UIWindow.Level(rawValue: max(UIWindow.Level.alert.rawValue, highest) + 1)
            let controller = UIHostingController(rootView: overlay)
            controller.view.backgroundColor = .clear
            controller.view.accessibilityViewIsModal = true
            window.rootViewController = controller
            coordinator.controller = controller
            coordinator.window = window
            window.isHidden = false
        }
        coordinator.window?.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
    }

    static func dismantleUIView(_ uiView: UIView, coordinator: Coordinator) { coordinator.close(animated: false) }

    @MainActor
    final class Coordinator {
        fileprivate var window: UIWindow?
        fileprivate var controller: UIHostingController<ThinkingOverlay>?
        fileprivate var backdrop: UIView?
        static func focusedEditor(in view: UIView) -> UITextView? {
            if let editor = view as? UITextView, editor.isFirstResponder { return editor }
            for child in view.subviews {
                if let editor = focusedEditor(in: child) { return editor }
            }
            return nil
        }
        func close(animated: Bool) {
            guard let closing = window else { return }
            closing.isUserInteractionEnabled = false
            window = nil
            controller = nil
            backdrop = nil
            let release = { closing.isHidden = true; closing.rootViewController = nil }
            if animated {
                UIView.animate(withDuration: 0.18, delay: 0, options: [.beginFromCurrentState, .curveEaseOut]) {
                    closing.alpha = 0
                } completion: { _ in release() }
            } else { release() }
        }
    }

    private final class OverlayWindow: UIWindow {
        override var canBecomeKey: Bool { false }
    }
}

private struct ThinkingBackdrop: UIViewRepresentable {
    let snapshot: UIView?
    let canvas: CGSize

    func makeUIView(context: Context) -> Backdrop {
        let backdrop = Backdrop()
        if let snapshot {
            snapshot.isUserInteractionEnabled = false
            backdrop.insertSubview(snapshot, at: 0)
        }
        backdrop.canvas = canvas
        return backdrop
    }

    func updateUIView(_ view: Backdrop, context: Context) { view.canvas = canvas }

    final class Backdrop: UIView {
        var canvas: CGSize = .zero { didSet { if oldValue != canvas { setNeedsLayout() } } }

        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            accessibilityElementsHidden = true
            clipsToBounds = true
        }

        required init?(coder: NSCoder) { nil }
        override func layoutSubviews() {
            super.layoutSubviews()
            for subview in subviews { subview.frame = CGRect(origin: .zero, size: canvas) }
        }
    }
}

private enum FocusBand {
    private static let context = CIContext(options: [.cacheIntermediates: false])

    @MainActor
    static func capture(_ source: UIWindow, focusY: CGFloat) -> UIView {
        let container = UIView(frame: source.bounds)
        if let snapshot = source.snapshotView(afterScreenUpdates: false) {
            snapshot.frame = container.bounds
            snapshot.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            container.addSubview(snapshot)
        }
        let overlay = UIImageView(frame: container.bounds)
        overlay.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        container.addSubview(overlay)
        DispatchQueue.main.async { [weak source, weak overlay] in
            guard let source, let overlay else { return }
            render(source, into: overlay, focusY: focusY)
        }
        return container
    }

    @MainActor
    private static func render(_ source: UIWindow, into overlay: UIImageView, focusY: CGFloat) {
        let format = UIGraphicsImageRendererFormat()
        format.scale = min(2, source.screen.scale)
        format.opaque = true
        var captured = false
        let frame = UIGraphicsImageRenderer(bounds: source.bounds, format: format).image { _ in
            captured = source.drawHierarchy(in: source.bounds, afterScreenUpdates: false)
        }
        guard captured, let pixels = frame.cgImage else { return }
        let scale = format.scale
        DispatchQueue.global(qos: .userInitiated).async { [weak overlay] in
            let input = CIImage(cgImage: pixels)
            let extent = input.extent
            // A one-pixel-wide mask spans the image. Only the band around the
            // control is out of focus; content above and below stays legible.
            let height = pixels.height
            let center = focusY * scale
            let width = 100 * scale
            let weights = (0..<height).map { row -> UInt8 in
                let distance = (CGFloat(row) - center) / width
                return UInt8((255 * exp(-distance * distance)).rounded())
            }
            guard let provider = CGDataProvider(data: Data(weights) as CFData),
                  let strip = CGImage(width: 1, height: height, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: 1,
                                      space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGBitmapInfo(rawValue: 0),
                                      provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent) else { return }
            let mask = CIImage(cgImage: strip).transformed(by: CGAffineTransform(scaleX: extent.width, y: 1))
            let blur = CIFilter.maskedVariableBlur()
            blur.inputImage = input.clampedToExtent()
            blur.mask = mask.clampedToExtent()
            blur.radius = Float(14 * scale)
            guard let blurred = blur.outputImage?.cropped(to: extent),
                  let output = context.createCGImage(blurred, from: extent) else { return }
            DispatchQueue.main.async { [weak overlay] in overlay?.image = UIImage(cgImage: output, scale: scale, orientation: .up) }
        }
    }
}

private struct ThinkingOverlay: View {
    let modelName: String
    let steps: [ComposerThinkingStep]
    let selected: Int
    let origin: CGPoint
    let backdrop: UIView?
    let keyboardTop: CGFloat?
    let reduceMotion: Bool
    let direction: LayoutDirection
    let choose: (Int) -> Void
    let chooseModel: () -> Void
    let dismiss: () -> Void
    @State private var opened = false
    @State private var dragging: Int?

    private static let height: CGFloat = 73
    private static let edge: CGFloat = 36.5
    private var index: Int { min(max(0, dragging ?? selected), steps.count - 1) }
    private var transition: Animation? { reduceMotion ? nil : .spring(duration: 0.32, bounce: 0.06) }

    var body: some View {
        GeometryReader { area in
            // The track covers the composer's control row, level with the label that opened it.
            let bottomLimit = (keyboardTop ?? area.size.height - 34) - Self.height / 2
            let center = CGPoint(x: area.size.width / 2, y: min(origin.y, bottomLimit))
            let width = min(342, max(160, area.size.width - 40))
            ZStack {
                ThinkingBackdrop(snapshot: backdrop, canvas: area.size)
                    .frame(height: min(area.size.height, keyboardTop ?? area.size.height))
                    .frame(maxHeight: .infinity, alignment: .top)
                    .overlay { CoveyColor.chatCanvas.opacity(0.35).allowsHitTesting(false) }
                    .opacity(opened ? 1 : 0)
                    .allowsHitTesting(false)
                Button(action: dismiss) {
                    Color.clear.frame(width: area.size.width, height: area.size.height).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L10n.text("关闭"))
                .accessibilityIdentifier("dismiss-composer-thinking")
                .opacity(opened ? 1 : 0)
                track(width: width)
                    .overlay(alignment: .top) { title.offset(y: -Self.height / 2 - 26) }
                    .foregroundStyle(CoveyColor.ink)
                    .scaleEffect(opened || reduceMotion ? 1 : 0.18)
                    .opacity(opened ? 1 : 0)
                    .position(opened || reduceMotion ? center : origin)
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("composer-thinking-picker")
            }
            .ignoresSafeArea()
        }
        .ignoresSafeArea()
        .onAppear { withAnimation(transition) { opened = true } }
        .accessibilityAction(.escape, dismiss)
    }

    private var titleLabel: some View {
        HStack(spacing: 5) {
            Text(modelName).fontWeight(.semibold).truncationMode(.middle)
            Text(steps[index].title).foregroundStyle(CoveyColor.inputHint).layoutPriority(1)
                .contentTransition(.opacity)
                .animation(reduceMotion ? nil : .easeInOut(duration: 0.16), value: index)
                .accessibilityIdentifier("thinking-current-label")
            Image(systemName: "chevron.forward").font(.system(size: 14, weight: .bold)).foregroundStyle(CoveyColor.inputHint)
        }
        .font(.system(size: 22))
        .lineLimit(1)
    }

    private var title: some View {
        Button { chooseModel() } label: {
            // Long names of a level, as in Russian, shrink instead of running off a small phone.
            ViewThatFits(in: .horizontal) {
                titleLabel.fixedSize()
                titleLabel.minimumScaleFactor(0.6)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 12)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityHint(L10n.text("选择模型"))
        .accessibilityIdentifier("thinking-choose-model")
    }

    private func track(width: CGFloat) -> some View {
        let stride = (width - Self.edge * 2) / CGFloat(max(1, steps.count - 1))
        let thumbX = Self.edge + CGFloat(index) * stride
        return ZStack(alignment: .leading) {
            Color.clear.coveyGlass(.regular, in: Capsule())
            Capsule().fill(CoveyColor.action)
                .frame(width: thumbX + 24.5 - 12, height: 49)
                .padding(.leading, 12)
            ForEach(steps.indices, id: \.self) { n in
                Circle()
                    .fill(n < index ? CoveyColor.accentForeground.opacity(0.22) : Color.primary.opacity(0.24))
                    .frame(width: 12, height: 12)
                    .padding(.leading, Self.edge - 6 + CGFloat(n) * stride)
            }
            Circle().fill(CoveyColor.accentForeground)
                .frame(width: 40, height: 40)
                .shadow(color: .black.opacity(0.12), radius: 3, y: 1)
                .padding(.leading, thumbX - 20)
            HStack(spacing: 0) {
                ForEach(steps.indices, id: \.self) { n in
                    Button { commit(n) } label: {
                        Color.clear.frame(maxWidth: .infinity, maxHeight: .infinity).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(steps[n].title)
                    .accessibilityAddTraits(n == index ? .isSelected : [])
                    .accessibilityIdentifier("thinking-step-" + String(n))
                }
            }
            .simultaneousGesture(DragGesture(minimumDistance: 5)
                .onChanged { value in
                    let next = tick(at: value.location.x, width: width, stride: stride)
                    if index != next { CoveyHaptics.play(.sliderStep) }
                    dragging = next
                }
                .onEnded { value in commit(tick(at: value.location.x, width: width, stride: stride)) })
        }
        .frame(width: width, height: Self.height)
        .animation(reduceMotion ? nil : .spring(duration: 0.24, bounce: 0.10), value: index)
    }

    private func tick(at x: CGFloat, width: CGFloat, stride: CGFloat) -> Int {
        let position = direction == .rightToLeft ? width - x : x
        return min(steps.count - 1, max(0, Int(((position - Self.edge) / max(1, stride)).rounded())))
    }

    private func commit(_ n: Int) {
        if selected != n {
            choose(n)
        }
        dragging = nil
    }
}

/// Plain list of the models the composer can use, closed with one full-width button.
struct ComposerModelSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    /// Closes this list first; one presentation has to end before the plans page can start.
    var onPlans: () -> Void = {}
    @State private var choosing: String?

    /// Whatever the server lists, in its order; models the plan does not include stay visible but locked.
    private var options: [ChatModel] {
        let usable = Set(model.composerModelOptions.map(\.id))
        return model.models.filter { usable.contains($0.id) || (!$0.allowed && $0.model != OfficialChatPolicy.deepSeekProID) }
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                ForEach(options) { option in
                    let selected = option.id == model.composerModelSelectionID
                    Button { needsPlan(option) ? openPlans() : choose(option) } label: {
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 1) {
                                Text(option.name).font(.body).multilineTextAlignment(.leading)
                                if option.allowed, options.contains(where: { $0.id != option.id && $0.name == option.name }) {
                                    Text(option.baseURL.flatMap { URL(string: $0)?.host } ?? option.sourceLabel)
                                        .font(.footnote).foregroundStyle(CoveyColor.stone)
                                }
                                if !option.allowed {
                                    Text(lockReason(option))
                                        .font(.footnote).foregroundStyle(CoveyColor.stone)
                                }
                            }
                            Spacer(minLength: 8)
                            if choosing == option.id { ProgressView().controlSize(.small) }
                            else if selected { CoveyGlyph(name: .check) }
                            else if !option.allowed { Image(systemName: "lock").font(.system(size: 15, weight: .medium)).foregroundStyle(CoveyColor.stone) }
                        }
                        .padding(.horizontal, 24)
                        .frame(minHeight: 56)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(choosing != nil || (!option.allowed && !needsPlan(option)) || model.isGenerating || !model.canUseAccount)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    .accessibilityIdentifier("composer-model-" + option.id)
                }
            }
            .padding(.top, 18)
        }
        .scrollBounceBehavior(.basedOnSize)
        .coveySafeAreaBar(edge: .bottom, fade: Color(uiColor: .systemBackground)) {
            Button { dismiss() } label: {
                Text(L10n.text("完成")).font(.body.weight(.medium)).foregroundStyle(CoveyColor.controlFace)
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .background(CoveyColor.controlInk, in: Capsule())
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 24).padding(.top, 10)
            .accessibilityIdentifier("composer-model-done")
        }
        .foregroundStyle(CoveyColor.ink)
        .presentationDetents([.height(min(600, CGFloat(options.count) * 56 + 112)), .large])
        .presentationDragIndicator(.hidden)
    }

    private func needsPlan(_ option: ChatModel) -> Bool { !option.allowed && option.minimumPlan != nil }

    private func lockReason(_ option: ChatModel) -> String {
        if option.source == .custom { return L10n.text("已停用") }
        guard let plan = option.minimumPlan.flatMap({ id in SubscriptionOffer.catalog.first { $0.id == id }?.title }) else { return L10n.text("当前账号不可用") }
        return L10n.text("\(plan) 及以上套餐可用")
    }

    private func openPlans() {
        onPlans()
    }

    private func choose(_ option: ChatModel) {
        guard option.id != model.composerModelSelectionID else { return }
        choosing = option.id
        Task { await model.chooseModel(option); choosing = nil }
    }
}
