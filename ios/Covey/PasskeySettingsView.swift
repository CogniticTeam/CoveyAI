import SwiftUI
import UIKit

/// Account settings → Passkeys: the account's passkeys, adding one on this device and removing one.
struct PasskeySettingsView: View {
    @EnvironmentObject private var model: AppModel
    @State private var passkeys: [PasskeyService.Passkey] = []
    @State private var loading = false
    @State private var loaded = false
    @State private var loadRequest = UUID()
    @State private var working: Action?
    @State private var operation: Task<Void, Never>?
    @State private var pendingRemoval: PasskeyService.Passkey?
    @State private var passwordRequest: PasswordRequest?
    @State private var password = ""

    private enum Action: Equatable {
        case add
        case remove(PasskeyService.Passkey)
    }

    /// The server wants the password again once the sign-in is older than 30 minutes.
    private struct PasswordRequest {
        let action: Action
        let wasWrong: Bool
    }

    var body: some View {
        SettingsPage {
            SettingsGroup {
                if !loaded {
                    if loading {
                        SkeletonGroup {
                            HStack(spacing: 12) {
                                Skeleton(radius: 12).frame(width: 42, height: 42)
                                VStack(alignment: .leading, spacing: 8) { SkeletonLine(width: 124, height: 16); SkeletonLine(width: 176, height: 13) }
                                Spacer(minLength: 4)
                            }
                            .padding(16)
                        }
                    } else {
                        Button { Task { await load() } } label: {
                            SettingsRow(icon: "arrow.clockwise", title: L10n.text("重试"), showsChevron: false)
                        }
                    }
                } else if passkeys.isEmpty {
                    Text(L10n.text("还没有通行密钥"))
                        .foregroundStyle(CoveyColor.stone)
                        .padding(16)
                        .frame(maxWidth: .infinity, minHeight: 54, alignment: .leading)
                }
                ForEach(passkeys) { passkey in
                    Button { pendingRemoval = passkey } label: { row(passkey) }
                        .disabled(unavailable)
                        .accessibilityIdentifier("passkey-" + passkey.id)
                    if passkey.id != passkeys.last?.id { SettingsDivider() }
                }
            }
            .animation(.easeOut(duration: 0.2), value: loaded)

            SettingsGroup(footer: passkeys.count >= PasskeyService.limit
                          ? L10n.text("最多可添加 10 个通行密钥。") : L10n.text("使用面容 ID、触控 ID 或设备密码登录 Covey。")) {
                Button { perform(.add) } label: {
                    SettingsRow(icon: "plus", title: L10n.text("添加通行密钥"), showsChevron: false, isLoading: working == .add)
                }
                .disabled(unavailable || passkeys.count >= PasskeyService.limit)
                .accessibilityIdentifier("passkey-add")
            }
        }
        .navigationTitle(L10n.text("通行密钥"))
        .navigationBarTitleDisplayMode(.inline)
        .preference(key: CoveyPanelBusyKey.self, value: working != nil)
        .task(id: model.identityGeneration) {
            operation?.cancel()
            passkeys = []
            loaded = false
            loading = false
            pendingRemoval = nil
            passwordRequest = nil
            await load()
        }
        .refreshable { await load() }
        .onDisappear { operation?.cancel() }
        .alert(L10n.text("移除此通行密钥？"), isPresented: Binding(
            get: { pendingRemoval != nil }, set: { if !$0 { pendingRemoval = nil } }
        ), presenting: pendingRemoval) { passkey in
            Button(L10n.text("移除"), role: .destructive) { perform(.remove(passkey)) }
            Button(L10n.text("取消"), role: .cancel) {}
        } message: { passkey in
            Text(L10n.text("“\(passkey.label)”将无法再登录 Covey，其他登录方式不受影响。"))
        }
        .alert(passwordRequest?.wasWrong == true ? L10n.text("当前密码不正确") : L10n.text("请输入当前密码"), isPresented: Binding(
            get: { passwordRequest != nil }, set: { if !$0 { passwordRequest = nil } }
        ), presenting: passwordRequest) { request in
            SecureField(L10n.text("密码"), text: $password)
                .textContentType(.password)
            Button(L10n.text("继续")) {
                let entered = password
                password = ""
                if !entered.isEmpty { perform(request.action, password: entered) }
            }
            Button(L10n.text("重新登录")) { password = ""; model.sheet = .login }
            Button(L10n.text("取消"), role: .cancel) { password = "" }
        } message: { _ in
            Text(L10n.text("为保护账号，需要确认是你本人。如果没有设置密码，请重新登录后再试。"))
        }
    }

    private var unavailable: Bool { loading || working != nil || !model.canUseAccount }

    private func row(_ passkey: PasskeyService.Passkey) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "person.badge.key")
                .font(.system(size: 19, weight: .medium))
                .frame(width: 42, height: 42)
                .background(CoveyColor.mist, in: RoundedRectangle(cornerRadius: 12))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: passkey.label).font(.body.weight(.medium))
                if let created = passkey.created {
                    Text(passkey.lastUsed.map { L10n.text("上次使用：\(day($0))") } ?? L10n.text("添加于 \(day(created))"))
                        .font(.subheadline)
                        .foregroundStyle(CoveyColor.stone)
                }
            }
            .multilineTextAlignment(.leading)
            Spacer(minLength: 4)
            if working == .remove(passkey) {
                ProgressView()
            } else {
                Image(systemName: "trash").foregroundStyle(CoveyColor.stone).accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, minHeight: 64, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityHint(L10n.text("移除"))
    }

    private func day(_ date: Date) -> String {
        date.formatted(.dateTime.year().month(.abbreviated).day().locale(L10n.locale))
    }

    private func load() async {
        guard !loading, model.canUseAccount else { return }
        let request = UUID(), identity = model.identityGeneration
        loadRequest = request
        loading = true
        defer { if request == loadRequest { loading = false } }
        do {
            let result = try await model.accountDataService().passkeys.list()
            guard !Task.isCancelled, request == loadRequest, identity == model.identityGeneration else { return }
            passkeys = result
            loaded = true
        } catch {
            if !Task.isCancelled, request == loadRequest, identity == model.identityGeneration {
                model.show(error) { Task { await load() } }
            }
        }
    }

    private func perform(_ action: Action, password: String? = nil) {
        guard !unavailable else { return }
        let identity = model.identityGeneration
        working = action
        operation = Task {
            defer { working = nil }
            do {
                let service = try model.accountDataService().passkeys
                switch action {
                case .add:
                    try await service.add(label: "Covey for " + UIDevice.current.localizedModel, password: password)
                    PasskeyUse.remember()
                case .remove(let passkey):
                    try await service.remove(passkey, password: password)
                    if identity == model.identityGeneration { passkeys.removeAll { $0.id == passkey.id } }
                }
                guard identity == model.identityGeneration else { return }
                await load()
            } catch {
                guard !Task.isCancelled, identity == model.identityGeneration, !AppErrorText.isCancellation(error) else { return }
                if case ChatError.http(403, let code?, _) = error, code == "password_required" || code == "wrong_password" {
                    passwordRequest = PasswordRequest(action: action, wasWrong: password != nil)
                    return
                }
                model.show(error)
                // The answer may have been lost after the server had already saved the change.
                if error is URLError, let latest = try? await model.accountDataService().passkeys.list(),
                   identity == model.identityGeneration { passkeys = latest }
            }
        }
    }
}

/// Whether a passkey was made or used here. Only then does the sign-in page prepare passkey suggestions above the
/// keyboard: each one opens a server flow, and those are limited per network.
enum PasskeyUse {
    private static let key = "covey.passkeyUsed"
    static var isKnown: Bool { UserDefaults.standard.bool(forKey: key) }
    static func remember() { UserDefaults.standard.set(true, forKey: key) }
}
