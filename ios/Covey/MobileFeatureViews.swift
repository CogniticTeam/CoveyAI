import SwiftUI

struct DeleteAccountView: View {
    @EnvironmentObject private var model: AppModel
    @State private var capability: AccountDeletionCapability?
    @StateObject private var authorization = AppleAccountAuthorization()
    @State private var code = ""
    @State private var confirmed = false
    @State private var busy = false
    @State private var codeSent = false
    @State private var deletionTask: Task<Void, Never>?

    private var canConfirm: Bool {
        guard let capability else { return false }
        return !busy && confirmed && (!capability.requiresEmailCode || code.count == 6)
    }

    var body: some View {
        Form {
            Group {
                Section {
                    Text(L10n.text("注销账号将删除账号、模型配置、绑定和服务器记录，此操作无法撤销。"))
                    if let email = model.account?.email, !email.isEmpty {
                        Text(email).foregroundStyle(CoveyColor.stone)
                    }
                }
                if let capability {
                    Section {
                        if capability.requiresEmailCode {
                            TextField(L10n.text("邮箱验证码"), text: $code)
                                .keyboardType(.numberPad)
                                .textContentType(.oneTimeCode)
                                .onChange(of: code) { _, value in code = AuthInputPolicy.verificationCode(value) }
                            Button(codeSent ? L10n.text("重新发送验证码") : L10n.text("发送验证码"), action: sendCode)
                        } else if !capability.appleRequired {
                            Link(L10n.text("QQ 互联 SDK 隐私保护声明"), destination: QQAccountSignIn.privacyURL)
                        }
                        Toggle(L10n.text("我确认永久注销此账号"), isOn: $confirmed).tint(.green)
                    }
                    .disabled(busy || authorization.working)

                    Section {
                        if capability.appleRequired {
                            if capability.revocationAvailable {
                                AppleAccountButton(authorization: authorization, model: model, linking: true,
                                                   enabled: canConfirm, deletionCode: code)
                                    .frame(height: 48)
                            }
                        } else {
                            Button(capability.requiresEmailCode ? L10n.text("永久注销账号") : L10n.text("通过 QQ 确认注销"),
                                   role: .destructive) { deleteAccount(confirmWithQQ: !capability.requiresEmailCode) }
                                .disabled(!canConfirm)
                        }
                    }
                }
            }
            .listRowBackground(CoveyColor.settingsCard)
        }
        .settingsList()
        .navigationTitle(L10n.text("注销账号"))
        .navigationBarTitleDisplayMode(.inline)
        .interactiveDismissDisabled(busy || authorization.working)
        .task {
            do {
                let current = try await model.accountSecurityService().deletionCapability()
                capability = current
                if current.appleRequired && !current.revocationAvailable { model.showError(L10n.text("暂时无法注销账号"), L10n.text("Apple 的注销服务暂不可用，请稍后重试。")) }
            } catch { model.show(error) }
        }
        .onDisappear {
            authorization.cancel()
            deletionTask?.cancel()
        }
    }

    private func sendCode() {
        busy = true
        Task {
            defer { busy = false }
            do {
                try await model.sendDeletionCode()
                codeSent = true
            } catch { model.show(error) }
        }
    }

    private func deleteAccount(confirmWithQQ: Bool) {
        let identity = model.identityGeneration
        let submittedCode = code
        busy = true
        deletionTask = Task {
            defer { busy = false }
            do {
                let qqAccessToken = confirmWithQQ ? try await QQAccountSignIn.shared.accessToken() : nil
                try Task.checkCancellation()
                guard identity == model.identityGeneration else { throw CancellationError() }
                try await model.deleteOwnAccount(code: submittedCode, qqAccessToken: qqAccessToken)
            } catch { if identity == model.identityGeneration { model.show(error) } }
        }
    }
}
