import AVFAudio
import AVFoundation
import Photos
import SwiftUI
import UserNotifications

/// The permissions Covey asks the phone for. Choosing photos and files, signing in and the clipboard use the
/// system's own pickers and need none, so they are not here.
enum SystemPermission: String, CaseIterable, Identifiable {
    case microphone, camera, photos, notifications

    var id: Self { self }

    var icon: String {
        switch self {
        case .microphone: "mic"
        case .camera: "camera"
        case .photos: "photo.badge.arrow.down"
        case .notifications: "bell.badge"
        }
    }

    var title: String {
        switch self {
        case .microphone: L10n.text("麦克风")
        case .camera: L10n.text("相机")
        case .photos: L10n.text("保存到相册")
        case .notifications: L10n.text("通知")
        }
    }

    var purpose: String {
        switch self {
        case .microphone: L10n.text("用于语音输入")
        case .camera: L10n.text("用于拍照提问和扫码登录")
        case .photos: L10n.text("只用于保存图片，不会读取你的照片")
        case .notifications: L10n.text("回答完成时通知你")
        }
    }

    fileprivate func isUndecided() async -> Bool {
        switch self {
        case .microphone: AVAudioApplication.shared.recordPermission == .undetermined
        case .camera: AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined
        case .photos: PHPhotoLibrary.authorizationStatus(for: .addOnly) == .notDetermined
        case .notifications: await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .notDetermined
        }
    }

    @MainActor fileprivate func request() async {
        switch self {
        case .microphone: _ = await AVAudioApplication.requestRecordPermission()
        case .camera: _ = await AVCaptureDevice.requestAccess(for: .video)
        case .photos: _ = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        case .notifications: await PushNotifications.shared.requestAuthorization()
        }
    }
}

/// What the first-run page still has to ask. The system asks for each permission once; a refusal is final here,
/// and the feature that needs it says later how to turn it on.
@MainActor
final class SystemPermissions: ObservableObject {
    /// nil until the phone has been asked how things stand.
    @Published private(set) var missing: [SystemPermission]?
    @Published private(set) var isAsking = false
    private static let askedKey = "setup.permissions.asked.v1"

    private var asked: Set<String> {
        get { Set(UserDefaults.standard.stringArray(forKey: Self.askedKey) ?? []) }
        set { UserDefaults.standard.set(newValue.sorted(), forKey: Self.askedKey) }
    }

    func check() async {
        guard missing == nil else { return }
        var undecided: [SystemPermission] = []
        for permission in SystemPermission.allCases where !asked.contains(permission.rawValue) {
            if await permission.isUndecided() { undecided.append(permission) }
        }
        missing = undecided
    }

    func ask() async {
        guard let missing, !isAsking else { return }
        isAsking = true
        for permission in missing {
            await permission.request()
            asked.insert(permission.rawValue)
        }
        isAsking = false
        self.missing = []
    }
}

enum SetupStep: Equatable {
    case checking
    case permissions([SystemPermission])
    case services(AIDataDisclosure)

    static func == (lhs: Self, rhs: Self) -> Bool {
        switch (lhs, rhs) {
        case (.checking, .checking): true
        case let (.permissions(a), .permissions(b)): a == b
        case let (.services(a), .services(b)): a.id == b.id
        default: false
        }
    }
}

struct SetupView: View {
    @EnvironmentObject private var model: AppModel
    let step: SetupStep
    @ObservedObject var permissions: SystemPermissions

    var body: some View {
        ZStack {
            CoveyColor.paper.ignoresSafeArea()
            switch step {
            case .checking: CoveyMark(size: 58)
            case .permissions(let missing): permissionsPage(missing).transition(.opacity)
            case .services(let disclosure):
                AIDataConsentPage(disclosure: disclosure, agreeTitle: L10n.text("同意全部并继续")) {
                    model.resolveSetupDisclosure(disclosure.id, allowed: $0)
                }
                .id(disclosure.id)
                .transition(.opacity)
            }
        }
        .accessibilityAddTraits(.isModal)
    }

    private func permissionsPage(_ missing: [SystemPermission]) -> some View {
        ConsentPageFrame(title: L10n.text("Covey 会用到这些权限"), detail: L10n.text("接下来 iOS 会逐项询问。你可以拒绝任何一项，之后也能在系统设置中更改。")) {
            VStack(alignment: .leading, spacing: 20) {
                ForEach(missing) { permission in
                    ConsentItem(title: permission.title, lines: [permission.purpose]) {
                        Image(systemName: permission.icon).font(.system(size: 21))
                    }
                }
            }
        } actions: {
            Button(L10n.text("继续")) { Task { await permissions.ask() } }
                .buttonStyle(InkButtonStyle())
                .disabled(permissions.isAsking)
                .accessibilityIdentifier("setup-permissions-continue")
        }
    }
}

/// Names every company and what it receives, before anything is sent. Nothing is agreed to in advance.
struct AIDataConsentPage: View {
    let disclosure: AIDataDisclosure
    let agreeTitle: String
    let answer: (Bool) -> Void

    /// The policy is linked here because this line stays on screen however long the list is.
    private var note: AttributedString {
        var link = AttributedString(L10n.text("隐私政策"))
        link.link = SettingsLinks.privacy
        link.foregroundColor = CoveyColor.ink
        link.underlineStyle = .single
        return AttributedString(L10n.text("不同意也能进入 Covey，但聊天、语音和图片会在使用前再次询问。可随时在设置中更改。") + " ") + link
    }

    var body: some View {
        ConsentPageFrame(title: L10n.text("允许与第三方 AI 共享数据？"),
                         detail: L10n.text("Covey 通过以下服务提供 AI 功能。只有在你使用相应功能时，它们才会收到列出的内容。")) {
            VStack(alignment: .leading, spacing: 20) {
                ForEach(disclosure.providers, id: \.self) { provider in
                    ConsentItem(title: provider.title, lines: disclosure.recipients.filter { $0.provider == provider }.map(\.explanation)) {
                        AIProviderIcon(provider: provider)
                    }
                }
            }
        } actions: {
            Text(note)
                .font(.footnote)
                .foregroundStyle(CoveyColor.stone)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, 4)
            Button(agreeTitle) { answer(true) }
                .buttonStyle(InkButtonStyle())
                .accessibilityIdentifier("ai-data-sharing-allow")
            Button(L10n.text("暂不同意")) { answer(false) }
                .buttonStyle(MistButtonStyle())
                .accessibilityIdentifier("ai-data-sharing-decline")
        }
    }
}

struct AIProviderIcon: View {
    let provider: AIDataDisclosure.Provider

    var body: some View {
        if let asset {
            Image("Model" + asset.rawValue).renderingMode(.template).resizable().scaledToFit().frame(width: 22, height: 22)
        } else {
            Image(systemName: symbol).font(.system(size: 19))
        }
    }

    private var asset: ModelBrand? {
        switch provider {
        case .deepSeek: .deepSeek
        case .openAI: .openAI
        case .anthropic: .claude
        case .image("volcengine", _): .volcengine
        case .image, .breeze, .custom: nil
        }
    }

    private var symbol: String {
        switch provider {
        case .image("cloudflare", _): "cloud"
        case .custom: "server.rack"
        case .breeze: "waveform"
        default: "photo"
        }
    }
}

private struct ConsentItem<Icon: View>: View {
    let title: String
    let lines: [String]
    @ViewBuilder let icon: Icon

    var body: some View {
        HStack(alignment: .top, spacing: 16) {
            icon.foregroundStyle(CoveyColor.ink).frame(width: 28, height: 24).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.body.weight(.medium)).foregroundStyle(CoveyColor.ink)
                ForEach(lines, id: \.self) { line in
                    Text(line).font(.subheadline).foregroundStyle(CoveyColor.stone)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// Mark, title and list in a readable column, with the answers always in reach at the bottom.
private struct ConsentPageFrame<Content: View, Actions: View>: View {
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.dynamicTypeSize) private var typeSize
    let title: String
    let detail: String
    @ViewBuilder let content: Content
    @ViewBuilder let actions: Actions

    /// With little height or very large text the answers scroll with the page; fixed, they would cover it.
    private var scrollsActions: Bool { verticalSizeClass == .compact || typeSize.isAccessibilitySize }

    var body: some View {
        GeometryReader { geometry in
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    VStack(alignment: .leading, spacing: 12) {
                        CoveyMark(size: 40).padding(.bottom, 8)
                        Text(title).font(.title.weight(.semibold)).foregroundStyle(CoveyColor.ink).accessibilityAddTraits(.isHeader)
                        Text(detail).font(.body).foregroundStyle(CoveyColor.stone)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    content
                    if scrollsActions { VStack(spacing: 10) { actions } }
                }
                .frame(maxWidth: 440)
                .padding(.horizontal, 24)
                .padding(.vertical, 32)
                .frame(maxWidth: .infinity, minHeight: geometry.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
            // Says that a long list goes on under the answers.
            .scrollIndicatorsFlash(onAppear: true)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !scrollsActions {
                VStack(spacing: 10) { actions }
                    .frame(maxWidth: 440)
                    .padding(.horizontal, 24)
                    .padding(.vertical, 12)
                    .frame(maxWidth: .infinity)
                    .background(CoveyColor.paper)
            }
        }
        .background(CoveyColor.paper.ignoresSafeArea())
    }
}

/// The same question when a feature needs a service that was not agreed to. What was being written stays.
private struct AIConsentSheet: ViewModifier {
    @EnvironmentObject private var model: AppModel
    let isActive: Bool

    func body(content: Content) -> some View {
        content.sheet(item: Binding(get: { isActive ? model.aiDataDisclosure : nil }, set: { value in
            if value == nil, let id = model.aiDataDisclosure?.id { model.dismissAIDataDisclosure(id) }
        })) { disclosure in
            AIDataConsentPage(disclosure: disclosure, agreeTitle: L10n.text("同意全部")) {
                model.resolveAIDataDisclosure(disclosure.id, allowed: $0)
            }
            .presentationDragIndicator(.visible)
        }
    }
}

extension View {
    func coveyAIConsentSheet(isActive: Bool = true) -> some View { modifier(AIConsentSheet(isActive: isActive)) }
}

extension AppModel {
    /// A refused permission is only brought up when its feature is used, with the way to turn it on.
    func showPermissionDenied(_ permission: SystemPermission) {
        let text = switch permission {
        case .microphone: (L10n.text("无法使用麦克风"), L10n.text("请在系统设置中允许 Covey 使用麦克风后重试。"))
        case .camera: (L10n.text("无法使用相机"), L10n.text("请在系统设置中允许 Covey 使用相机后重试。"))
        case .photos: (L10n.text("无法保存到相册"), L10n.text("请在系统设置中允许保存图片到相册。"))
        case .notifications: (L10n.text("通知"), L10n.text("已关闭"))
        }
        showError(text.0, text.1, retryTitle: L10n.text("打开设置")) {
            if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
        }
    }
}
