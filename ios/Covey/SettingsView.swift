import SwiftUI
import UIKit

/// The root list holds only what people come here for. Everything else sits one level down, grouped by purpose.
struct SettingsView: View {
    @EnvironmentObject private var model: AppModel
    @ObservedObject private var appUpdate = AppUpdateNotice.shared
    @State private var isClearingHistory = false

    var body: some View {
        SettingsPage(maxContentWidth: 900) {
            SettingsGroup(outlined: true) {
                NavigationLink {
                    AccountSettingsView(isClearingHistory: $isClearingHistory)
                } label: {
                    SettingsAccountRow(account: model.account)
                }
                .accessibilityIdentifier("settings-account")
                SettingsDivider()
                NavigationLink { SubscriptionQuotaView() } label: {
                    SettingsRow(icon: "creditcard", title: L10n.text("订阅与额度"))
                }
                .accessibilityIdentifier("settings-subscription-quota")
                // Messages live in the account page and surface here only while something is unread.
                if model.canUseAccount, model.unreadMessages > 0 {
                    SettingsDivider()
                    SettingsInboxRow()
                }
            }

            SettingsGroup(outlined: true) {
                NavigationLink { MemorySettingsView() } label: {
                    SettingsRow(icon: "brain.head.profile", title: L10n.text("记忆与偏好"))
                }
                .accessibilityIdentifier("settings-memory")
                SettingsDivider()
                NavigationLink { VoiceSettingsView() } label: {
                    SettingsRow(icon: "waveform", title: L10n.text("语音"))
                }
                .accessibilityIdentifier("settings-voice")
            }

            SettingsGroup(outlined: true) {
                SettingsPickerRow(icon: "circle.lefthalf.filled", title: L10n.text("外观"), selection: $model.appearance,
                                  selectionDescription: model.appearance.title) {
                    ForEach(AppAppearance.allCases, id: \.self) { appearance in Text(appearance.title).tag(appearance) }
                }
                SettingsDivider()
                NavigationLink { GeneralSettingsView() } label: {
                    SettingsRow(icon: "gearshape", title: L10n.text("通用"))
                }
                .accessibilityIdentifier("settings-general")
                SettingsDivider()
                NavigationLink {
                    DataSettingsView(isClearingHistory: $isClearingHistory)
                } label: {
                    SettingsRow(icon: "hand.raised", title: L10n.text("数据与隐私"))
                }
                .accessibilityIdentifier("settings-data-management")
                SettingsDivider()
                NavigationLink { AboutSettingsView() } label: {
                    SettingsRow(icon: "info.circle", title: L10n.text("关于"),
                                value: appUpdate.update == nil ? nil : L10n.text("发现新版本"), showsDot: appUpdate.update != nil)
                }
                .accessibilityIdentifier("settings-about")
            }
        }
        .navigationTitle(L10n.text("设置"))
        .navigationBarTitleDisplayMode(.inline)
        .interactiveDismissDisabled(isClearingHistory || model.isSigningOut)
    }
}

private struct SettingsAccountRow: View {
    var account: AccountProfile?

    var body: some View {
        HStack(spacing: 12) {
            if let account {
                AccountAvatar(profile: account, size: 44)
            } else {
                Image(systemName: "person.crop.circle").font(.system(size: 36)).frame(width: 44, height: 44)
                    .foregroundStyle(CoveyColor.settingsSecondary).accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(account?.displayName ?? L10n.text("登录 Covey")).font(.body.weight(.semibold))
                if let account, !account.email.isEmpty {
                    Text(account.email).font(.subheadline).foregroundStyle(CoveyColor.settingsSecondary)
                        .lineLimit(1).truncationMode(.middle)
                }
            }
            Spacer(minLength: 8)
            Image(systemName: "chevron.forward")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(CoveyColor.settingsSecondary)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, minHeight: 68, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

private struct SettingsInboxRow: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        NavigationLink { InboxView() } label: {
            SettingsRow(icon: model.unreadMessages > 0 ? "envelope.badge" : "envelope", title: L10n.text("消息"),
                        value: model.unreadMessages > 0 ? L10n.text("\(model.unreadMessages) 条未读") : nil)
        }
        .accessibilityIdentifier("settings-inbox")
    }
}

private struct AboutSettingsView: View {
    @EnvironmentObject private var model: AppModel
    @ObservedObject private var appUpdate = AppUpdateNotice.shared

    var body: some View {
        SettingsPage {
            SettingsGroup {
                Button {
                    UIPasteboard.general.string = "Covey \(appVersion)"
                    model.banner = L10n.text("已复制")
                } label: {
                    SettingsRow(icon: "info.circle", title: "Covey", value: appVersion, showsChevron: false)
                }
                .accessibilityHint(L10n.text("复制"))
                .accessibilityIdentifier("settings-version")
                if let update = appUpdate.update {
                    SettingsDivider()
                    Button { appUpdate.openStore() } label: {
                        SettingsRow(icon: "arrow.down.circle", title: L10n.text("发现新版本"), value: update.version, showsDot: true)
                    }
                    .accessibilityHint("App Store")
                    .accessibilityIdentifier("settings-update")
                }
            }
            SettingsGroup {
                link("questionmark.circle", L10n.text("帮助与反馈"), SettingsLinks.feedback)
                SettingsDivider()
                link("doc.text", L10n.text("服务协议"), SettingsLinks.terms)
                SettingsDivider()
                link("lock.shield", L10n.text("隐私政策"), SettingsLinks.privacy)
            }
        }
        .navigationTitle(L10n.text("关于"))
        .navigationBarTitleDisplayMode(.inline)
    }

    private func link(_ icon: String, _ title: String, _ url: URL) -> some View {
        Link(destination: url) { SettingsRow(icon: icon, title: title) }
    }

    private var appVersion: String {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
        if let version, let build { return "\(version) (\(build))" }
        return version ?? build ?? L10n.text("未提供")
    }
}

/// A menu row: a tap anywhere on it opens the menu, which grows out of the value at its trailing end.
/// The system centres a menu on its label, so a `Menu` around the whole row opens mid-screen, and one around
/// the value alone answers only there. `RowMenuHost` keeps the label small and opens it from the rest of the row,
/// the way a system form does.
struct SettingsPickerRow<Selection: Hashable, Choices: View>: View {
    let icon: String
    let title: String
    @Binding var selection: Selection
    let selectionDescription: String
    @ViewBuilder var choices: () -> Choices
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        SettingsRowLayout(icon: icon) {
            // The value drops under the title when both do not fit on one line.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    SettingsRowTitle(text: title)
                    Spacer(minLength: 8)
                    slot(value: selectionDescription)
                }
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        SettingsRowTitle(text: title)
                        SettingsRowValue(text: selectionDescription)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    slot(value: nil)
                }
            }
        }
        .accessibilityHidden(true)
        .overlayPreferenceValue(RowMenuSlot.self) { slot in
            GeometryReader { row in
                if let slot {
                    let label = row[slot.bounds]
                    RowMenuHost(menu: menu(value: slot.value, row: CGRect(origin: .zero, size: row.size).offsetBy(dx: -label.minX, dy: -label.minY)),
                                labelFrame: label)
                        .opacity(isEnabled ? 1 : 0.45)
                }
            }
        }
    }

    /// Holds the place of the menu's label, which the menu itself draws there.
    private func slot(value: String?) -> some View {
        RowMenuLabel(value: value).hidden()
            .anchorPreference(key: RowMenuSlot.self, value: .bounds) { RowMenuSlot(value: value, bounds: $0) }
    }

    private func menu(value: String?, row: CGRect) -> some View {
        Menu {
            Picker(title, selection: $selection) { choices() }.pickerStyle(.inline)
        } label: {
            RowMenuLabel(value: value)
        }
        // VoiceOver outlines the whole row, as it does for the rows around it.
        .contentShape(.accessibility, Path(row))
        .accessibilityLabel(title)
        .accessibilityValue(selectionDescription)
        .accessibilityIdentifier("settings-picker-row-" + title)
        .disabled(!isEnabled)
    }
}

private struct RowMenuLabel: View {
    var value: String?

    var body: some View {
        HStack(spacing: 12) {
            if let value { SettingsRowValue(text: value) }
            SettingsRowIndicator(name: "chevron.up.chevron.down")
        }
    }
}

private struct RowMenuSlot: PreferenceKey {
    let value: String?
    let bounds: Anchor<CGRect>

    static var defaultValue: RowMenuSlot? { nil }
    static func reduce(value: inout RowMenuSlot?, nextValue: () -> RowMenuSlot?) { value = value ?? nextValue() }
}

/// Lays a menu out at its label's size and opens it when the row around it is tapped.
private struct RowMenuHost<MenuContent: View>: UIViewControllerRepresentable {
    let menu: MenuContent
    let labelFrame: CGRect

    func makeUIViewController(context: Context) -> Controller { Controller(menu: menu) }

    func updateUIViewController(_ controller: Controller, context: Context) {
        controller.host.rootView = menu
        controller.area.labelFrame = labelFrame
    }

    final class Controller: UIViewController {
        let host: UIHostingController<MenuContent>
        let area = RowTouchArea()

        init(menu: MenuContent) {
            host = UIHostingController(rootView: menu)
            super.init(nibName: nil, bundle: nil)
        }

        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

        override func loadView() {
            view = area
            host.safeAreaRegions = []
            host.view.backgroundColor = .clear
            addChild(host)
            area.addSubview(host.view)
            area.target = host.view
            host.didMove(toParent: self)
        }
    }
}

private final class RowTouchArea: UIView {
    weak var target: UIView?
    var labelFrame = CGRect.zero { didSet { if labelFrame != oldValue { setNeedsLayout() } } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(openMenu)))
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func layoutSubviews() {
        super.layoutSubviews()
        target?.frame = labelFrame
    }

    /// Touches on the label reach the menu by themselves; this answers for the rest of the row.
    @objc private func openMenu() {
        guard let target else { return }
        let center = CGPoint(x: target.bounds.midX, y: target.bounds.midY)
        (target.hitTest(center, with: nil) as? UIControl)?.performPrimaryAction()
    }
}

struct SettingsMenuPicker<Selection: Hashable, Choices: View>: View {
    @Binding var selection: Selection
    let accessibilityName: String
    var selectionDescription: String? = nil
    @ViewBuilder var choices: () -> Choices

    var body: some View {
        Group {
            if let selectionDescription { control.accessibilityValue(selectionDescription) }
            else { control }
        }
    }

    private var control: some View {
        Picker("", selection: $selection) { choices() }
            .pickerStyle(.menu)
            .labelsHidden()
            .tint(CoveyColor.stone)
            .accessibilityLabel(accessibilityName)
            .frame(minWidth: 44, minHeight: 44)
    }
}

private struct AccountSettingsView: View {
    @EnvironmentObject private var model: AppModel
    @Binding var isClearingHistory: Bool
    @State private var refreshTask: Task<Void, Never>?
    @StateObject private var appleAuthorization = AppleAccountAuthorization()

    var body: some View {
        SettingsPage {
            if let account = model.account {
                SettingsGroup {
                    HStack(spacing: 12) {
                        AccountAvatar(profile: account, size: 44)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(account.displayName).font(.body.weight(.semibold))
                            Text(account.email.isEmpty ? L10n.text("未绑定邮箱") : account.email)
                                .font(.subheadline)
                                .foregroundStyle(CoveyColor.settingsSecondary)
                                .textSelection(.enabled)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .frame(maxWidth: .infinity, minHeight: 68, alignment: .leading)
                }

                if model.canUseAccount {
                    SettingsGroup {
                        NavigationLink { AccountDevicesView() } label: {
                            SettingsRow(icon: "iphone.and.arrow.forward", title: L10n.text("设备管理"))
                        }
                        .accessibilityIdentifier("settings-devices")
                        SettingsDivider()
                        NavigationLink { PasskeySettingsView() } label: {
                            SettingsRow(icon: "person.badge.key", title: L10n.text("通行密钥"))
                        }
                        .accessibilityIdentifier("settings-passkeys")
                        SettingsDivider()
                        SettingsInboxRow()
                    }
                }

                // The account refreshes by itself whenever Covey comes to the front; only a session that could not be verified needs a hand.
                if account.banned != true && !model.sessionVerified {
                    SettingsGroup {
                        Button {
                            let owner = model.owner
                            refreshTask?.cancel()
                            refreshTask = Task { @MainActor in
                                guard !Task.isCancelled, owner == model.owner else { return }
                                await model.refreshAccount(reportConnectionFailure: true)
                            }
                        } label: {
                            SettingsRow(icon: "arrow.clockwise", title: L10n.text("刷新账号连接"),
                                        showsChevron: false, isLoading: model.isRefreshingModels)
                        }
                        .disabled(mutationsUnavailable || model.isRefreshingModels)
                        SettingsDivider()
                        Button { model.sheet = .login } label: {
                            SettingsRow(icon: "person.crop.circle.badge.checkmark", title: L10n.text("重新登录"))
                        }
                        .disabled(mutationsUnavailable || model.isRefreshingModels)
                    }
                }

                SettingsGroup(footer: model.isGenerating ? L10n.text("请先停止当前回答，再更改账号设置。") : nil) {
                    if model.appleAccountLink?.linked == true {
                        SettingsRow(icon: "apple.logo", title: "Apple", value: L10n.text("已连接"), showsChevron: false)
                    } else {
                        AppleAccountButton(authorization: appleAuthorization, model: model, linking: true,
                                           enabled: !mutationsUnavailable)
                            .frame(height: 48).padding(16)
                    }
                }
                .task { await model.refreshAppleAccountLink() }

                SettingsGroup {
                    SettingsSignOutRow(isUnavailable: mutationsUnavailable)
                    SettingsDivider()
                    NavigationLink { DeleteAccountView() } label: {
                        SettingsRow(icon: "person.crop.circle.badge.xmark", title: L10n.text("注销账号"), isDestructive: true)
                    }
                    .accessibilityIdentifier("settings-delete-account")
                }
            } else {
                SettingsGroup {
                    Button { model.sheet = .login } label: {
                        SettingsRow(icon: "person.crop.circle", title: L10n.text("登录 Covey"))
                    }
                    .disabled(mutationsUnavailable)
                }
            }
        }
        .navigationTitle(L10n.text("账号管理"))
        .navigationBarTitleDisplayMode(.inline)
        .interactiveDismissDisabled(isClearingHistory || model.isSigningOut)
        .onDisappear { refreshTask?.cancel(); refreshTask = nil; appleAuthorization.cancel() }
        .onChange(of: model.owner) { _, _ in refreshTask?.cancel(); refreshTask = nil }
    }

    private var mutationsUnavailable: Bool {
        model.isGenerating || model.isStopping || model.isBootstrapping || model.isSigningOut || isClearingHistory
    }
}

private struct DataSettingsView: View {
    @EnvironmentObject private var model: AppModel
    @Binding var isClearingHistory: Bool
    @State private var confirmsClear = false
    @State private var clearOwner: String?
    @State private var isRetryingStorage = false

    var body: some View {
        SettingsPage {
            SettingsGroup {
                NavigationLink { ShareLinksView() } label: {
                    SettingsRow(icon: "link", title: L10n.text("分享的链接"))
                }
                .accessibilityIdentifier("settings-share-links")
                .disabled(!model.canUseAccount)
                SettingsDivider()
                NavigationLink { ConversationTransferView() } label: { SettingsRow(icon: "square.and.arrow.up", title: L10n.text("导入与导出")) }
                    .accessibilityIdentifier("settings-transfer")
            }
            SettingsGroup {
                NavigationLink { AIDataSharingView() } label: {
                    SettingsRow(icon: "hand.raised", title: L10n.text("第三方 AI 数据授权"),
                                value: model.canUseAccount ? model.aiDataSharingStatus : nil)
                }
                .accessibilityIdentifier("settings-ai-data-sharing")
                .disabled(!model.canUseAccount)
                if let watermark = model.imageWatermark {
                    SettingsDivider()
                    NavigationLink { ImageWatermarkView() } label: {
                        SettingsRow(icon: "checkmark.seal", title: L10n.text("AI 生成水印管理"), value: watermark.visible ? L10n.text("带水印") : L10n.text("无水印"))
                    }
                    .accessibilityIdentifier("settings-image-watermark")
                }
                if model.canUseAccount, model.hasManageableChatGPTAccount || model.customModels.contains(where: { !$0.option.isGPTModel }) {
                    SettingsDivider()
                    NavigationLink { ConnectedModelsView() } label: { SettingsRow(icon: "key", title: L10n.text("已连接的模型")) }
                        .accessibilityIdentifier("settings-connected-models")
                }
            }
            SettingsGroup {
                if model.storageError != nil {
                    Button {
                        isRetryingStorage = true
                        Task {
                            await model.retryStorage()
                            isRetryingStorage = false
                        }
                    } label: {
                        SettingsRow(icon: "externaldrive.badge.exclamationmark", title: isRetryingStorage ? L10n.text("正在重试保存…") : L10n.text("重试保存"),
                                    showsChevron: false, isLoading: isRetryingStorage)
                    }
                    .disabled(isRetryingStorage || model.isGenerating || isClearingHistory || model.isSigningOut)
                    SettingsDivider()
                }
                Button(role: .destructive) {
                    clearOwner = model.owner
                    confirmsClear = true
                } label: {
                    SettingsRow(icon: "trash", title: isClearingHistory ? L10n.text("正在清除…") : L10n.text("清除此设备的聊天记录"),
                                showsChevron: false, isDestructive: true, isLoading: isClearingHistory)
                }
                .disabled(isClearingHistory || model.isSigningOut || model.isBootstrapping)
            }
        }
        .navigationTitle(L10n.text("数据与隐私"))
        .navigationBarTitleDisplayMode(.inline)
        .interactiveDismissDisabled(isClearingHistory || model.isSigningOut)
        .preference(key: CoveyPanelBusyKey.self, value: isClearingHistory)
        .onChange(of: model.owner) { _, _ in
            confirmsClear = false
            clearOwner = nil
        }
        .confirmationDialog(L10n.text("清除聊天记录？"), isPresented: $confirmsClear, titleVisibility: .visible) {
            Button(L10n.text("清除聊天记录"), role: .destructive) {
                guard let owner = clearOwner, owner == model.owner else { return }
                CoveyHaptics.play(.deleted)
                isClearingHistory = true
                Task {
                    guard owner == model.owner else { isClearingHistory = false; return }
                    await model.clearHistory()
                    isClearingHistory = false
                }
            }
            Button(L10n.text("取消"), role: .cancel) {}
        } message: {
            Text(L10n.text("此设备上当前账号的聊天记录将永久清除，无法撤销。\(model.isGenerating ? L10n.text("正在生成的回答也会停止。") : "")"))
        }
    }
}

/// Models and accounts connected before 1.1.3, when Covey could still add them. They keep working in the
/// composer; this is where their saved keys can be deleted.
private struct ConnectedModelsView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var removing: CustomModel?
    @State private var removalOwner: String?

    private var saved: [CustomModel] { model.customModels.filter { !$0.option.isGPTModel } }
    private var locked: Bool {
        !model.canUseAccount || model.isGenerating || model.isStopping || model.isBootstrapping || model.isSigningOut
    }

    var body: some View {
        SettingsPage {
            if !saved.isEmpty {
                SettingsGroup {
                    ForEach(saved) { custom in
                        if custom.id != saved.first?.id { SettingsDivider() }
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(custom.name).font(.body)
                                Text(URL(string: custom.baseURL)?.host ?? custom.baseURL)
                                    .font(.footnote).foregroundStyle(CoveyColor.settingsSecondary).lineLimit(1).truncationMode(.middle)
                            }
                            Spacer(minLength: 8)
                            Button(L10n.text("移除"), role: .destructive) {
                                removalOwner = model.owner
                                removing = custom
                            }
                            .frame(minHeight: 44)
                            .disabled(locked)
                        }
                        .padding(.horizontal, 16).padding(.vertical, 8)
                    }
                }
            }
            if model.hasManageableChatGPTAccount {
                SettingsGroup {
                    NavigationLink { ChatGPTAccountSettingsView() } label: {
                        SettingsRow(icon: "person.crop.circle.badge.checkmark", title: L10n.text("ChatGPT 账户额度"))
                    }
                    .accessibilityIdentifier("connected-chatgpt")
                }
            }
        }
        .navigationTitle(L10n.text("已连接的模型"))
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: model.owner) { _, _ in removing = nil }
        .confirmationDialog(L10n.text("移除自定义模型？"), isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
                            titleVisibility: .visible, presenting: removing) { custom in
            Button(L10n.text("移除模型"), role: .destructive) {
                guard removalOwner == model.owner, !locked else { return }
                do { try model.removeCustomModel(custom); CoveyHaptics.play(.deleted) } catch { model.show(error) }
                if saved.isEmpty, !model.hasManageableChatGPTAccount { dismiss() }
            }
            Button(L10n.text("取消"), role: .cancel) {}
        } message: { custom in
            Text(L10n.text("将移除「\(custom.name)」及不再使用的密钥，聊天记录保留。"))
        }
    }
}

private struct SettingsAuthenticationSection: View {
    @EnvironmentObject private var model: AppModel
    @State private var refreshTask: Task<Void, Never>?

    var body: some View {
        Section {
            if !model.canUseAccount, model.account?.banned != true {
                Text(L10n.text("请先登录 Covey 并确认账号连接，再管理模型。"))
                    .font(.subheadline)
                    .foregroundStyle(CoveyColor.stone)
            }
            Button(model.account == nil ? L10n.text("登录 Covey") : L10n.text("重新登录 Covey")) {
                model.sheet = .login
            }
            .frame(minWidth: 44, minHeight: 44)
            .disabled(model.canUseAccount || model.isGenerating || model.isStopping || model.isSigningOut || model.isBootstrapping)
            if model.account != nil && model.account?.banned != true && !model.canUseAccount {
                Button {
                    let owner = model.owner
                    refreshTask?.cancel()
                    refreshTask = Task { @MainActor in
                        guard !Task.isCancelled, owner == model.owner else { return }
                        await model.refreshAccount(reportConnectionFailure: true)
                    }
                } label: {
                    HStack(spacing: 8) {
                        if model.isRefreshingModels { ProgressView() }
                        Text(L10n.text("刷新账号连接"))
                    }
                    .frame(minWidth: 44, minHeight: 44)
                }
                .disabled(model.isRefreshingModels || model.isGenerating || model.isStopping || model.isSigningOut || model.isBootstrapping)
            }
        }
        .listRowBackground(CoveyColor.settingsCard)
        .task {
            if model.account?.banned == true { model.presentAccountSuspension() }
            else if model.canUseAccount { model.showError(L10n.text("当前账号已切换"), L10n.text("请返回后重新打开此页。")) }
        }
        .onDisappear { refreshTask?.cancel(); refreshTask = nil }
        .onChange(of: model.owner) { _, _ in refreshTask?.cancel(); refreshTask = nil }
    }
}

private struct SettingsSignOutRow: View {
    @EnvironmentObject private var model: AppModel
    @State private var confirmsSignOut = false
    @State private var signOutOwner: String?
    var isUnavailable: Bool

    var body: some View {
        Button(role: .destructive) {
            signOutOwner = model.owner
            confirmsSignOut = true
        } label: {
            SettingsRow(icon: "rectangle.portrait.and.arrow.right", title: model.isSigningOut ? L10n.text("正在退出…") : L10n.text("退出登录"),
                        showsChevron: false, isDestructive: true, isLoading: model.isSigningOut)
        }
        .disabled(isUnavailable)
        .onChange(of: model.owner) { _, _ in
            confirmsSignOut = false
            signOutOwner = nil
        }
        .onDisappear {
            confirmsSignOut = false
            signOutOwner = nil
        }
        .confirmationDialog(L10n.text("退出登录？"), isPresented: $confirmsSignOut, titleVisibility: .visible) {
            Button(L10n.text("退出登录"), role: .destructive) {
                guard !isUnavailable, let owner = signOutOwner, owner == model.owner else { return }
                Task { @MainActor in
                    guard owner == model.owner, !model.isSigningOut, !model.isBootstrapping, !model.isGenerating, !model.isStopping else { return }
                    await model.signOut()
                }
            }
            Button(L10n.text("取消"), role: .cancel) { signOutOwner = nil }
        } message: {
            Text(L10n.text("此设备上的聊天记录会保留，重新登录后可继续查看。"))
        }
    }
}

struct AppHelpView: View {
    var body: some View {
        SettingsPage {
            SettingsGroup {
                Link(destination: SettingsLinks.feedback) {
                    SettingsRow(icon: "bubble.left.and.bubble.right", title: L10n.text("前往 GitHub Issues"))
                }
            }
        }
        .navigationTitle(L10n.text("帮助与反馈"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

enum SettingsLinks {
    static var terms: URL { RemoteContent.link("terms", "https://cogniticteam.com/terms/") }
    static var privacy: URL { RemoteContent.link("privacy", "https://cogniticteam.com/privacy/") }
    static var feedback: URL { RemoteContent.link("feedback", "https://github.com/CogniticTeam/CoveyAI/issues") }
}

/// Own the complete row, including the chevron and padding, as a single native button.
private struct SettingsNavigationButton<Label: View>: View {
    var action: () -> Void
    @ViewBuilder var label: () -> Label

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                label().frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.forward")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(CoveyColor.settingsSecondary)
                    .accessibilityHidden(true)
            }
            .foregroundStyle(CoveyColor.ink)
            .padding(.horizontal, 20)
            .frame(maxWidth: .infinity, minHeight: 54)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowInsets(EdgeInsets())
    }
}

struct SettingsPage<Content: View>: View {
    private let maxContentWidth: CGFloat
    private let content: Content

    init(maxContentWidth: CGFloat = CoveyLayout.contentWidth, @ViewBuilder content: () -> Content) {
        self.maxContentWidth = maxContentWidth
        self.content = content()
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                content
            }
            .padding(.horizontal, 16)
            .padding(.top, 16)
            .padding(.bottom, 28)
            .frame(maxWidth: maxContentWidth)
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(.plain)
        .sidewaysSwipesDoNotTap()
        .tint(CoveyColor.ink)
        .settingsPanel()
    }
}

struct SettingsGroup<Content: View>: View {
    private let title: String?
    private let footer: String?
    private let outlined: Bool
    private let content: Content

    init(_ title: String? = nil, footer: String? = nil, outlined: Bool = false, @ViewBuilder content: () -> Content) {
        self.title = title
        self.footer = footer
        self.outlined = outlined
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let title {
                Text(title)
                    .font(.footnote)
                    .foregroundStyle(CoveyColor.settingsSecondary)
                    .padding(.horizontal, 16)
            }
            VStack(spacing: 0) {
                content
            }
            .background(CoveyColor.settingsCard, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
            .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
            .overlay {
                if outlined {
                    RoundedRectangle(cornerRadius: 24).strokeBorder(CoveyColor.line.opacity(0.72))
                        .allowsHitTesting(false)
                }
            }
            if let footer {
                Text(footer)
                    .font(.footnote)
                    .foregroundStyle(CoveyColor.settingsSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 16)
            }
        }
    }
}

struct SettingsRow: View {
    var icon: String
    var title: String
    var value: String? = nil
    /// A blue dot before the value: something new is there.
    var showsDot = false
    var avatar: AccountProfile? = nil
    var showsChevron = true
    var accessory = "chevron.forward"
    var isDestructive = false
    var isLoading = false

    var body: some View {
        SettingsRowLayout(icon: icon, avatar: avatar, isDestructive: isDestructive) {
            if let value {
                // The value drops under the title when both do not fit on one line.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) {
                        SettingsRowTitle(text: title)
                        Spacer(minLength: 8)
                        dottedValue(value)
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        SettingsRowTitle(text: title)
                        dottedValue(value)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            } else {
                SettingsRowTitle(text: title)
                Spacer(minLength: 8)
            }
            if isLoading {
                ProgressView()
            } else if showsChevron {
                SettingsRowIndicator(name: accessory)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func dottedValue(_ value: String) -> some View {
        HStack(spacing: 6) {
            if showsDot { AppUpdateDot() }
            SettingsRowValue(text: value)
        }
    }
}

/// The frame every settings row shares: its icon, insets, height and tap area.
private struct SettingsRowLayout<Content: View>: View {
    @Environment(\.isEnabled) private var isEnabled
    var icon: String
    var avatar: AccountProfile? = nil
    var isDestructive = false
    @ViewBuilder var content: () -> Content

    var body: some View {
        HStack(spacing: 12) {
            Group {
                if let avatar {
                    AccountAvatar(profile: avatar, size: 28)
                } else {
                    Image(systemName: icon).font(.system(size: 20))
                }
            }
            .frame(width: 24, height: 24)
            .accessibilityHidden(true)
            content()
        }
        .foregroundStyle(isDestructive ? Color.red : CoveyColor.ink)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, minHeight: 54, alignment: .leading)
        .contentShape(Rectangle())
        .opacity(isEnabled ? 1 : 0.45)
    }
}

private struct SettingsRowTitle: View {
    let text: String

    var body: some View {
        Text(text).font(.body).fixedSize(horizontal: false, vertical: true)
    }
}

private struct SettingsRowValue: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let text: String

    var body: some View {
        Text(text)
            .font(.body)
            .foregroundStyle(CoveyColor.settingsSecondary)
            .lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
            .truncationMode(.middle)
    }
}

private struct SettingsRowIndicator: View {
    let name: String

    var body: some View {
        Image(systemName: name)
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(CoveyColor.settingsSecondary)
            .accessibilityHidden(true)
    }
}

struct SettingsDivider: View {
    var body: some View {
        Rectangle()
            .fill(CoveyColor.settingsSeparator)
            .frame(height: 0.5)
            .padding(.leading, 50)
            .padding(.trailing, 14)
            .accessibilityHidden(true)
    }
}

/// A switch with the same icon column, padding and height as SettingsRow.
struct SettingsToggleRow: View {
    var icon: String
    var title: String
    @Binding var isOn: Bool

    var body: some View {
        Toggle(isOn: $isOn) {
            HStack(spacing: 12) {
                Image(systemName: icon).font(.system(size: 20)).frame(width: 24, height: 24).accessibilityHidden(true)
                Text(title).font(.body).fixedSize(horizontal: false, vertical: true)
            }
        }
        .tint(.green)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, minHeight: 54)
    }
}

struct ChatGPTAccountSettingsView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pageOwner: String?
    @State private var isVisible = false
    @State private var operation: Operation?
    @State private var operationID: UUID?
    @State private var workTask: Task<Void, Never>?
    @State private var catalog: [ChatGPTCatalogModel] = []
    @State private var selectedIDs = Set<String>()
    @State private var catalogQuery = ""
    @State private var confirmsDisconnect = false
    @State private var disconnectOwner: String?

    private enum Operation: Equatable {
        case refreshing, loadingCatalog, saving, disconnecting
    }

    var body: some View {
        List {
            if !canManage {
                SettingsAuthenticationSection()
            } else {
                connectionSection
                if model.chatGPTStatus?.connected == true && model.chatGPTStatus?.needsReauth != true {
                    catalogSection
                }
                if model.hasManageableChatGPTAccount {
                    Section {
                        Button(L10n.text("断开 ChatGPT 连接"), role: .destructive) {
                            disconnectOwner = model.owner
                            confirmsDisconnect = true
                        }
                        .frame(minWidth: 44, minHeight: 44)
                        .disabled(operation != nil || connectionUnavailable)
                    }
                    .listRowBackground(CoveyColor.settingsCard)
                }
            }
        }
        .settingsList()
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle(L10n.text("ChatGPT 账户额度"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(L10n.text("保存"), action: saveSelection)
                    .frame(minWidth: 44, minHeight: 44)
                    .disabled(!canSaveSelection)
            }
        }
        .preference(key: CoveyPanelConfirmationKey.self, value: true)
        .preference(key: CoveyPanelBusyKey.self, value: operation != nil)
        .interactiveDismissDisabled(operation != nil)
        .animation(CoveyMotion.page(reduceMotion: reduceMotion), value: catalog.map(\.id))
        .onAppear {
            isVisible = true
            if pageOwner == nil { pageOwner = model.owner }
            refreshConnection()
        }
        .onDisappear {
            isVisible = false
            cancelWork()
            clearDisconnect()
        }
        .onChange(of: model.owner) { _, _ in invalidateIdentity() }
        .onChange(of: model.canUseAccount) { _, allowed in
            if !allowed { invalidateIdentity() }
            else if isVisible && pageOwner == model.owner { refreshConnection() }
        }
        .onChange(of: model.chatGPTStatus?.needsReauth == true, initial: true) { _, needsReauth in
            if needsReauth { model.showChatGPTExpired() }
        }
        .confirmationDialog(L10n.text("断开 ChatGPT 连接？"), isPresented: $confirmsDisconnect, titleVisibility: .visible) {
            Button(L10n.text("断开连接"), role: .destructive, action: disconnect)
            Button(L10n.text("取消"), role: .cancel) { clearDisconnect() }
        } message: {
            Text(L10n.text("此设备上的 ChatGPT 授权将移除，正在生成的回答会停止。"))
        }
    }

    private var connectionSection: some View {
        Section {
            HStack {
                Text(L10n.text("连接状态"))
                Spacer(minLength: 8)
                Text(connectionTitle)
                    .foregroundStyle(CoveyColor.stone)
            }
            .frame(minHeight: 44)
            if let status = model.chatGPTStatus, !status.email.isEmpty {
                Text(status.email)
                    .font(.subheadline)
                    .foregroundStyle(CoveyColor.stone)
                    .privacySensitive()
                    .textSelection(.enabled)
                    .frame(minHeight: 44, alignment: .leading)
            }
            if model.isGenerating {
                Text(L10n.text("回答生成中，停止后可修改启用模型；你仍可断开连接。"))
                    .font(.subheadline)
                    .foregroundStyle(CoveyColor.stone)
            }
            if operation == .refreshing || operation == .disconnecting || operation == .saving {
                ProgressView(operationTitle)
                    .frame(minHeight: 44)
            }
            Button { refreshConnection() } label: {
                Label(L10n.text("刷新连接与目录"), systemImage: "arrow.clockwise")
                    .frame(minWidth: 44, minHeight: 44)
            }
            .disabled(operation != nil || connectionUnavailable)
            if operation != nil && operation != .saving && operation != .disconnecting {
                Button(L10n.text("取消当前操作")) {
                    cancelWork()
                }
                .frame(minWidth: 44, minHeight: 44)
            }
        } header: {
            Text(L10n.text("ChatGPT 订阅")).settingsCaption()
        }
        .listRowBackground(CoveyColor.settingsCard)
    }

    private var catalogSection: some View {
        Section {
            if operation == .loadingCatalog {
                SkeletonGroup(label: L10n.text("正在读取账户模型目录…")) { ModelRowsSkeleton() }
            }
            if catalog.isEmpty && operation != .loadingCatalog {
                Text(L10n.text("还没有可选的模型。"))
                    .font(.subheadline)
                    .foregroundStyle(CoveyColor.stone)
            }
            if !catalog.isEmpty {
                HStack {
                    Text(L10n.text("已勾选 \(selectedIDs.count) 个"))
                        .font(.footnote)
                        .foregroundStyle(CoveyColor.stone)
                    Spacer(minLength: 8)
                    Button(selectedIDs.isEmpty ? L10n.text("全选") : L10n.text("清除勾选")) {
                        withAnimation(CoveyMotion.page(reduceMotion: reduceMotion)) {
                            selectedIDs = selectedIDs.isEmpty ? Set(catalog.map(\.id)) : []
                        }
                    }
                    .frame(minWidth: 44, minHeight: 44)
                    .disabled(operation != nil || mutationUnavailable || (selectedIDs.isEmpty && catalog.count > 200))
                }
                TextField(L10n.text("筛选账户模型"), text: $catalogQuery)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .settingsTextInput()
                    .accessibilityLabel(L10n.text("筛选 ChatGPT 模型目录"))
                ForEach(filteredCatalog) { item in
                    Button { toggleModel(item.id) } label: {
                        SettingsModelCheckRow(title: item.name, detail: item.name == item.id ? nil : item.id,
                                              isSelected: selectedIDs.contains(item.id))
                    }
                    .buttonStyle(.plain)
                    .disabled(operation != nil || mutationUnavailable)
                }
                if filteredCatalog.isEmpty {
                    Text(L10n.text("没有匹配的模型。"))
                        .font(.footnote)
                        .foregroundStyle(CoveyColor.stone)
                }
            }
        } header: {
            Text(L10n.text("选择启用的模型")).settingsCaption()
        }
        .listRowBackground(CoveyColor.settingsCard)
    }

    private var canManage: Bool {
        model.canUseAccount && (pageOwner == nil || pageOwner == model.owner)
    }

    private var connectionUnavailable: Bool {
        !canManage || model.isBootstrapping || model.isStopping || model.isSigningOut
    }

    private var mutationUnavailable: Bool { connectionUnavailable || model.isGenerating }

    private var connectionTitle: String {
        guard let status = model.chatGPTStatus else { return L10n.text("尚未读取") }
        if status.needsReauth { return L10n.text("未连接") }
        return status.connected ? L10n.text("已连接") : L10n.text("未连接")
    }

    private var operationTitle: String {
        switch operation {
        case .refreshing: L10n.text("正在读取连接状态…")
        case .saving: L10n.text("正在保存启用模型…")
        case .disconnecting: L10n.text("正在断开连接…")
        default: L10n.text("正在处理…")
        }
    }

    private var filteredCatalog: [ChatGPTCatalogModel] {
        let query = catalogQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        return query.isEmpty ? catalog : catalog.filter { $0.name.localizedCaseInsensitiveContains(query) || $0.id.localizedCaseInsensitiveContains(query) }
    }

    private var canSaveSelection: Bool {
        guard !mutationUnavailable, operation == nil, model.chatGPTStatus?.connected == true,
              model.chatGPTStatus?.needsReauth != true, !catalog.isEmpty else { return false }
        return selectedIDs != Set(model.chatGPTStatus?.selectedModelIDs ?? [])
    }

    private func refreshConnection() {
        guard !connectionUnavailable, operation == nil else { return }
        run(.refreshing) { owner, request in
            await model.refreshChatGPTStatus()
            try checkCurrent(request, owner: owner)
            catalog = model.chatGPTStatus?.models.filter { !ChatModel.isGPTModelID($0.id) } ?? []
            selectedIDs = Set(model.chatGPTStatus?.selectedModelIDs ?? []).intersection(Set(catalog.map(\.id)))
            guard model.chatGPTStatus?.connected == true, model.chatGPTStatus?.needsReauth != true else { return }
            operation = .loadingCatalog
            let items = try await model.fetchChatGPTModels()
            try checkCurrent(request, owner: owner)
            adoptCatalog(items)
        }
    }

    private func adoptCatalog(_ items: [ChatGPTCatalogModel]) {
        catalog = items
        selectedIDs = Set(model.chatGPTStatus?.selectedModelIDs ?? []).intersection(Set(items.map(\.id)))
    }

    private func toggleModel(_ id: String) {
        guard !mutationUnavailable, operation == nil else { return }
        if !selectedIDs.contains(id) && selectedIDs.count >= 200 {
            model.showError(L10n.text("选择的模型过多"), L10n.text("每个服务最多添加 200 个模型。"))
            CoveyHaptics.play(.failed)
            return
        }
        withAnimation(CoveyMotion.page(reduceMotion: reduceMotion)) {
            if !selectedIDs.insert(id).inserted { selectedIDs.remove(id) }
        }
    }

    private func saveSelection() {
        guard canSaveSelection else { return }
        let ids = catalog.map(\.id).filter { selectedIDs.contains($0) }
        run(.saving) { owner, request in
            try await model.selectChatGPTModels(ids)
            try checkCurrent(request, owner: owner)
            selectedIDs = Set(model.chatGPTStatus?.selectedModelIDs ?? [])
        }
    }

    private func disconnect() {
        guard disconnectOwner == model.owner, !connectionUnavailable, operation == nil else { return }
        clearDisconnect()
        run(.disconnecting) { owner, request in
            try await model.disconnectChatGPT()
            try checkCurrent(request, owner: owner)
            catalog = []
            selectedIDs = []
            catalogQuery = ""
        }
    }

    private func run(_ next: Operation, action: @escaping @MainActor (String, UUID) async throws -> Void) {
        guard isVisible, !connectionUnavailable, operation == nil, let owner = pageOwner, owner == model.owner else { return }
        let request = UUID()
        operationID = request
        operation = next

        workTask = Task { @MainActor in
            defer {
                if operationID == request { operationID = nil; operation = nil; workTask = nil }
            }
            do {
                try checkCurrent(request, owner: owner)
                try await action(owner, request)
            } catch {
                guard isCurrent(request, owner: owner), !(error is CancellationError) else { return }
                await model.refreshChatGPTStatus()
                guard isCurrent(request, owner: owner) else { return }
                if model.chatGPTStatus?.needsReauth == true { catalog = []; selectedIDs = [] }
                model.show(error)
            }
        }
    }

    private func isCurrent(_ request: UUID, owner: String) -> Bool {
        !Task.isCancelled && isVisible && canManage && pageOwner == owner && model.owner == owner && operationID == request
    }

    private func checkCurrent(_ request: UUID, owner: String) throws {
        try Task.checkCancellation()
        guard isCurrent(request, owner: owner) else { throw CancellationError() }
    }

    private func cancelWork() {
        operationID = nil
        workTask?.cancel()
        workTask = nil
        operation = nil
    }

    private func clearDisconnect() {
        confirmsDisconnect = false
        disconnectOwner = nil
    }

    private func invalidateIdentity() {
        cancelWork()
        clearDisconnect()
        catalog = []
        selectedIDs = []
        catalogQuery = ""

    }
}

private struct SettingsModelCheckRow: View {
    var title: String
    var detail: String? = nil
    var isSelected: Bool
    var badge: String? = nil

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: isSelected ? "checkmark.square.fill" : "square")
                .font(.system(size: 20))
                .foregroundStyle(isSelected ? CoveyColor.accentText : CoveyColor.stone)
                .frame(width: 24, height: 24)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(.subheadline)
                    .foregroundStyle(CoveyColor.ink)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
                if let detail {
                    Text(detail)
                        .font(.system(.caption, design: .monospaced))
                        .foregroundStyle(CoveyColor.stone)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }
            Spacer(minLength: 0)
            if let badge {
                Text(badge)
                    .font(.caption)
                    .foregroundStyle(CoveyColor.stone)
            }
        }
        .padding(.vertical, 4)
        .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityValue(isSelected ? L10n.text("已勾选") : L10n.text("未勾选"))
    }
}

extension View {
    func settingsPanel() -> some View {
        background(CoveyColor.settingsBackground)
            .foregroundStyle(CoveyColor.ink)
            .toolbarBackground(CoveyColor.settingsBackground, for: .navigationBar)
    }

    /// One look for every List and Form in Settings, matching SettingsPage. The panel clears list margins for its full-width
    /// lists, which would square off grouped sections, so the margin is set again here.
    func settingsList() -> some View {
        font(.body)
            .listStyle(.insetGrouped)
            .environment(\.defaultMinListRowHeight, 54)
            .listRowSpacing(0)
            .listSectionSpacing(22)
            .listRowSeparatorTint(CoveyColor.settingsSeparator)
            .scrollContentBackground(.hidden)
            .contentMargins(.horizontal, 15, for: .scrollContent)
            // A list that touches the safe area extends under the unfolded Duo's side rail, which cuts the cards off there.
            .padding(.horizontal, 1)
            .frame(maxWidth: CoveyLayout.contentWidth)
            .frame(maxWidth: .infinity)
            .settingsPanel()
    }

    /// Section headers and footers; `settingsList()` would otherwise give them the row font and colour.
    func settingsCaption() -> some View {
        font(.footnote).foregroundStyle(CoveyColor.settingsSecondary)
    }

    func settingsTextInput() -> some View {
        font(.body)
            .textFieldStyle(.plain)
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
            .background(CoveyColor.mist, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}
