import SwiftUI
import UIKit

/// Puts the reminder in its own window above every sheet, so that whatever is open, written or being answered stays as it is.
struct ReminderWindowAnchor: UIViewRepresentable {
    let reminder: Reminder?
    let model: AppModel

    func makeUIView(context: Context) -> AnchorView { AnchorView() }
    func updateUIView(_ view: AnchorView, context: Context) { view.show(reminder, model: model) }
    static func dismantleUIView(_ view: AnchorView, coordinator: ()) { view.close(animated: false) }

    final class AnchorView: UIView {
        private var overlay: UIWindow?
        private var shown: Reminder?
        private var wanted: Reminder?
        private weak var model: AppModel?

        func show(_ reminder: Reminder?, model: AppModel) { wanted = reminder; self.model = model; refresh() }
        override func didMoveToWindow() { super.didMoveToWindow(); refresh() }

        private func refresh() {
            guard let window, let scene = window.windowScene, let model else { return }
            overlay?.overrideUserInterfaceStyle = window.overrideUserInterfaceStyle
            guard wanted != shown else { return }
            guard let wanted else { close(animated: true); return }
            close(animated: false)
            window.endEditing(true)
            let host = ReminderHost(rootView: ReminderView(reminder: wanted).environmentObject(model)
                .environment(\.locale, L10n.locale).environment(\.layoutDirection, model.language.isRTL ? .rightToLeft : .leftToRight).tint(CoveyColor.accent))
            host.view.backgroundColor = .clear
            let overlay = UIWindow(windowScene: scene)
            // Under the forced update, over everything else.
            overlay.windowLevel = .alert + 900
            overlay.rootViewController = host
            overlay.overrideUserInterfaceStyle = window.overrideUserInterfaceStyle
            overlay.alpha = 0
            overlay.makeKeyAndVisible()
            UIView.animate(withDuration: 0.45) { overlay.alpha = 1 }
            self.overlay = overlay
            shown = wanted
            UIAccessibility.post(notification: .screenChanged, argument: host.view)
        }

        func close(animated: Bool) {
            guard let old = overlay else { return }
            overlay = nil; shown = nil
            let finish = { old.isHidden = true; old.rootViewController = nil }
            window?.makeKey()
            if animated { old.isUserInteractionEnabled = false; UIView.animate(withDuration: 0.4, animations: { old.alpha = 0 }, completion: { _ in finish() }) } else { finish() }
        }
    }
}

/// The app's alerts go to the key window. They wait while this one is it (CoveyErrorAlertPresenter).
protocol HoldsAlerts {}
private final class ReminderHost<Content: View>: UIHostingController<Content>, HoldsAlerts {}

struct ReminderView: View {
    let reminder: Reminder
    @EnvironmentObject private var model: AppModel

    var body: some View {
        switch reminder {
        case .region(let code): RegionReminder(place: Self.name(of: code)) { model.readRegionReminder() }
        case .age: AgeReminder()
        }
    }

    /// Hong Kong, Macao and Taiwan are supported, so CN is the mainland.
    static func name(of code: String) -> String {
        code == "CN" ? L10n.text("中国大陆") : L10n.locale.localizedString(forRegionCode: code) ?? code
    }
}

/// One page: the dots, the words, something below them, the buttons.
private struct ReminderPage<Extra: View, Actions: View>: View {
    let id: String
    let shape: ReminderShape
    let text: String
    var step: (at: Int, of: Int)?
    @ViewBuilder var extra: Extra
    @ViewBuilder var actions: Actions

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @AccessibilityFocusState private var reads: Bool

    var body: some View {
        GeometryReader { geometry in
            let small = geometry.size.height < 620 || typeSize.isAccessibilitySize
            VStack(spacing: 0) {
                ScrollView {
                    VStack(spacing: small ? 16 : 36) {
                        ReminderDots(shape: shape)
                            .frame(width: min(geometry.size.width * 0.7, small ? 130 : 270), height: min(geometry.size.width * 0.7, small ? 130 : 270))
                        VStack(spacing: 18) {
                            RisingText(text: text, reduceMotion: reduceMotion).accessibilityFocused($reads)
                            extra
                        }
                        // The picture keeps its place while the words change.
                        .frame(maxWidth: 520, minHeight: small ? 0 : 250, alignment: .topLeading)
                        .id(id)
                        .transition(reduceMotion ? .opacity : .asymmetric(insertion: .identity, removal: .opacity.combined(with: .offset(y: -10))))
                    }
                    .padding(.horizontal, 28)
                    .padding(.vertical, 24)
                    .frame(maxWidth: .infinity, minHeight: max(0, geometry.size.height - 150))
                }
                .scrollBounceBehavior(.basedOnSize)
                VStack(spacing: 18) {
                    VStack(spacing: 10) { actions }.frame(maxWidth: 380).animation(nil, value: id)
                    if let step { ReminderSteps(at: step.at, count: step.of) }
                }
                .padding(.horizontal, 28)
                .padding(.top, 8)
                .padding(.bottom, 16)
            }
        }
        .background(CoveyColor.paper.ignoresSafeArea())
        .animation(.easeIn(duration: 0.24), value: id)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityIdentifier("reminder-" + id)
        .task(id: id) { try? await Task.sleep(for: .milliseconds(350)); reads = true }
    }
}

private struct RisingText: View {
    let text: String
    let reduceMotion: Bool
    @State private var share = 0.0

    var body: some View {
        let long = text.count > 170 || (text.count > 70 && text.unicodeScalars.contains { (0x3040...0x9FFF).contains($0.value) || (0xAC00...0xD7AF).contains($0.value) })
        Text(text)
            .font(long ? .body.weight(.medium) : .title3.weight(.medium))
            .lineSpacing(long ? 6 : 7)
            .foregroundStyle(CoveyColor.ink)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .textRenderer(RisingWords(share: reduceMotion ? 1 : share))
            .onAppear { withAnimation(.linear(duration: min(1.9, 0.7 + Double(text.count) * 0.011)).delay(0.18)) { share = 1 } }
    }
}

private struct ReminderSteps: View {
    let at: Int, count: Int
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: 6) {
            ForEach(0..<count, id: \.self) { index in
                Capsule().fill(index == at ? CoveyColor.ink : CoveyColor.mist).frame(width: index == at ? 24 : 6, height: 4)
            }
        }
        .animation(reduceMotion ? nil : .spring(duration: 0.5, bounce: 0.1), value: at)
        .accessibilityHidden(true)
    }
}

#if DEBUG
/// Pictures without a network or an account: `--reminder-fixture region`, `age` or `age-held` turns the pages by itself.
enum ReminderFixture {
    static let shown: Reminder? = {
        guard let at = CommandLine.arguments.firstIndex(of: "--reminder-fixture"), CommandLine.arguments.indices.contains(at + 1) else { return nil }
        return CommandLine.arguments[at + 1].hasPrefix("age") ? .age : .region("CN")
    }()
    static let held = CommandLine.arguments.contains("age-held")
    static func turn(_ next: @MainActor () -> Void) async {
        guard shown != nil else { return }
        try? await Task.sleep(for: .seconds(4))
        if !Task.isCancelled { await next() }
    }
}
#endif

private struct RegionReminder: View {
    let place: String
    let done: () -> Void
    @State private var page = 0

    private var pages: [(ReminderShape, String)] {
        [(.wave, L10n.text("你所在地位于不支持地区列表里，为此我们想提醒你几件事情。")),
         (.globe, L10n.text("你刚才暴露了你的 IP 地址，看起来你像是在\(place)，而这个地区不属于我们支持的地区。")),
         (.apart, L10n.text("你之前的 IP 并不符合你现在的 IP，但不管是用 VPN 访问，还是你旅游到达了此处，又或者你的 VPN 失效了，我们的支持地区政策必须要求你在支持的地区进行访问，否则你将在这段时间无法访问，直至你到达支持的地区进行访问。")),
         (.closed, L10n.text("现在你将被禁止访问，直至你下次打开 Covey，我们将再次检测你的地区，核查你是否在支持的地区。"))]
    }

    var body: some View {
        ReminderPage(id: "region-\(page + 1)", shape: pages[page].0, text: pages[page].1, step: (page, pages.count)) {} actions: {
            Button(L10n.text("继续")) { if page + 1 < pages.count { page += 1 } else { done() } }.buttonStyle(InkButtonStyle())
        }
        #if DEBUG
        .task(id: page) { await ReminderFixture.turn { if page + 1 < pages.count { page += 1 } } }
        #endif
    }
}

private struct AgeReminder: View {
    private enum Step: String { case first, second, third, consent, explain, checking, retry, cleared, review, held, failed }
    @EnvironmentObject private var model: AppModel
    @State private var step = Step.first
    @State private var statement = ""
    @State private var showsCamera = false

    private var page: (shape: ReminderShape, text: String) {
        switch step {
        case .first: (.wave, L10n.text("你看似是一位年龄低于 18 岁的用户，为此我们想提醒你几件事情。"))
        case .second: (.pause, L10n.text("根据 Covey 的使用条款，我们仅向年满 18 岁的用户提供服务。我们系统检测到你的行为疑似是一位未成年人，为遵守使用条款，我们需要停下来先验证你的年龄。"))
        case .third: (.face, L10n.text("现在，你需要拍一张自拍照，DeepSeek 会识别你的照片并判断你的年龄，若你的年龄疑似低于 18 岁，你的账户将面临封禁。但 DeepSeek 难免会有误判的时候，如果你对封禁后的结果不满，你可以进行申诉，提交有力的证明你是成年人的证据能够帮助我们更快审核你的申诉。"))
        case .consent: (.face, L10n.text("照片会发送给 DeepSeek（服务器位于中国）估测年龄，Covey 不保存照片。是否使用由你决定，也可以换一种方式证明。"))
        case .explain: (.wave, L10n.text("请说明你如何证明自己已年满 18 岁，不要填写证件号码。"))
        case .checking: (.globe, L10n.text("正在估测年龄…"))
        case .retry: (.face, L10n.text("这张照片无法判断。请在光线充足的地方重拍，画面里只有你一个人的脸。"))
        case .cleared: (.done, L10n.text("谢谢，年龄验证已完成。"))
        case .review: (.wave, L10n.text("这次无法确定你的年龄，我们会人工核查。核查期间，你可以继续使用 Covey。"))
        case .held: (.closed, L10n.text("照片显示你可能未满 18 岁，你的账户已暂停使用。如果有误判，你可以申诉。"))
        case .failed: (.apart, L10n.text("现在无法完成检查。你可以先继续使用，我们稍后再请你验证。"))
        }
    }
    private var reading: Int? { [.first, .second, .third].firstIndex(of: step) }

    var body: some View {
        ReminderPage(id: "age-" + step.rawValue, shape: page.shape, text: page.text, step: reading.map { ($0, 3) }) {
            if step == .explain {
                TextField("", text: $statement, axis: .vertical)
                    .lineLimit(4...8)
                    .padding(14)
                    .background(CoveyColor.card, in: RoundedRectangle(cornerRadius: 14))
                    .accessibilityLabel(page.text)
                    .onChange(of: statement) { _, text in if text.count > 3000 { statement = String(text.prefix(3000)) } }
            }
        } actions: { buttons }
        .fullScreenCover(isPresented: $showsCamera) {
            SelfieCapture { photo in
                showsCamera = false
                if let photo { send { try await $0.sendPhoto(photo, token: $1) } }
            }
            .ignoresSafeArea()
        }
        #if DEBUG
        .task(id: step) {
            await ReminderFixture.turn {
                let all: [Step] = [.first, .second, .third, .consent, .explain, .checking, .retry, .cleared, .review, .held, .failed]
                if let at = all.firstIndex(of: step), at + 1 < all.count { step = all[at + 1] }
            }
        }
        #endif
    }

    @ViewBuilder private var buttons: some View {
        switch step {
        case .first: next(.second)
        case .second: next(.third)
        case .third: next(.consent); later
        case .consent, .retry:
            // Without a camera there is still the other way.
            if UIImagePickerController.isSourceTypeAvailable(.camera) { Button(L10n.text("同意并拍照")) { showsCamera = true }.buttonStyle(InkButtonStyle()) }
            Button(L10n.text("换一种方式")) { step = .explain }.buttonStyle(MistButtonStyle())
            later
        case .explain:
            Button(L10n.text("提交")) {
                let words = statement.trimmingCharacters(in: .whitespacesAndNewlines)
                send { try await $0.sendStatement(words, token: $1) }
            }
            .buttonStyle(InkButtonStyle()).disabled(statement.trimmingCharacters(in: .whitespacesAndNewlines).count < 10)
            Button(L10n.text("返回")) { step = .consent }.buttonStyle(MistButtonStyle())
        case .checking: ProgressView().frame(minHeight: 48)
        case .cleared: Button(L10n.text("完成")) { model.finishAgeReminder(settled: true) }.buttonStyle(InkButtonStyle())
        case .review: Button(L10n.text("继续")) { model.finishAgeReminder(settled: true) }.buttonStyle(InkButtonStyle())
        // The way to appeal is the one every suspended account has.
        case .held: Button(L10n.text("提交申诉")) { model.finishAgeReminder(settled: true); model.presentAccountSuspension() }.buttonStyle(InkButtonStyle())
        case .failed: Button(L10n.text("继续")) { model.finishAgeReminder(settled: false) }.buttonStyle(InkButtonStyle())
        }
    }

    /// On hold the way out leads to what stays open: chats, plan, account and its deletion.
    @ViewBuilder private var later: some View {
        #if DEBUG
        let held = model.ageHeld || ReminderFixture.held
        #else
        let held = model.ageHeld
        #endif
        if held { Button(L10n.text("稍后验证")) { model.finishAgeReminder(settled: false) }.buttonStyle(MistButtonStyle()) }
    }
    private func next(_ to: Step) -> some View { Button(L10n.text("继续")) { step = to }.buttonStyle(InkButtonStyle()) }

    private func send(_ work: @escaping (AgeCheckService, String) async throws -> AgeCheckService.Result) {
        step = .checking
        Task {
            guard let (service, token) = model.ageCheckService() else { step = .failed; return }
            do {
                step = switch try await work(service, token) { case .cleared: .cleared; case .review: .review; case .banned: .held; case .retry: .retry }
            } catch { step = .failed }
        }
    }
}

/// The front camera of the system. The picture stays in memory: no file, no photo library.
private struct SelfieCapture: UIViewControllerRepresentable {
    var completion: (Data?) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(completion: completion) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.cameraCaptureMode = .photo
        if UIImagePickerController.isCameraDeviceAvailable(.front) { picker.cameraDevice = .front }
        picker.delegate = context.coordinator
        return picker
    }
    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UINavigationControllerDelegate, UIImagePickerControllerDelegate {
        let completion: (Data?) -> Void
        init(completion: @escaping (Data?) -> Void) { self.completion = completion }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { completion(nil) }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            completion((info[.originalImage] as? UIImage).flatMap(Self.small))
        }
        /// Drawn anew at 512 points: the picture only, without the place, time and device a camera writes into the file.
        private static func small(_ image: UIImage) -> Data? {
            let scale = min(1, 512 / max(image.size.width, image.size.height, 1)), format = UIGraphicsImageRendererFormat()
            format.scale = 1; format.opaque = true
            let size = CGSize(width: max(1, (image.size.width * scale).rounded()), height: max(1, (image.size.height * scale).rounded()))
            let drawn = UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
            return [0.86, 0.7, 0.5].lazy.compactMap { drawn.jpegData(compressionQuality: $0) }.first { $0.count <= 170_000 }
        }
    }
}
