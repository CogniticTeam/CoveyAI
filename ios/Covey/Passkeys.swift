import AuthenticationServices
import Foundation
import UIKit

/// Passkeys with Apple's system sheet, on the same flow API and relying party Covey for Mac uses,
/// so a passkey made on one works on the other.
///
/// 1. `POST /auth/passkeys/start` opens a five-minute flow (`id` + `pollSecret`, the secret stays in memory).
/// 2. `POST /auth/passkeys/options` returns WebAuthn options whose challenge is good for two minutes.
/// 3. The system sheet makes or uses the passkey for `cogniticteam.com`.
/// 4. `POST /auth/passkeys/verify` checks the result; a sign-in also gets a one-time return code.
/// 5. `POST /auth/passkeys/poll` with that code releases the session token.
///
/// Needs `webcredentials:cogniticteam.com` in the entitlements and this app listed under
/// `webcredentials` in https://cogniticteam.com/.well-known/apple-app-site-association.
struct PasskeyService: Sendable {
    static let relyingParty = "cogniticteam.com"
    /// What the server allows for one account.
    static let limit = 10

    let client: HTTPClient
    let baseURL: URL
    var token: String?

    enum Failure: AppErrorTextProviding {
        case duplicate, notConfigured, cannotAdd, cannotSignIn

        var errorText: AppErrorText {
            switch self {
            case .duplicate: AppErrorText(L10n.text("此设备已有这个账号的通行密钥"), L10n.text("无需重复添加，可以直接用它登录。"))
            case .notConfigured: AppErrorText(L10n.text("此设备还不能保存通行密钥"), L10n.text("请先在系统设置中设置锁屏密码，并开启 iCloud 钥匙串。"))
            case .cannotAdd: AppErrorText(L10n.text("无法添加通行密钥"), L10n.text("请稍后重试。"))
            case .cannotSignIn: AppErrorText(L10n.text("通行密钥暂不可用"), L10n.text("请使用其他方式登录。"))
            }
        }
    }

    struct Passkey: Decodable, Identifiable, Equatable, Sendable {
        let id: String
        let label: String
        let created_at: String
        let last_used_at: String?

        var created: Date? { Self.date(created_at) }
        var lastUsed: Date? { last_used_at.flatMap(Self.date) }

        private static func date(_ value: String) -> Date? {
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            return formatter.date(from: value) ?? ISO8601DateFormatter().date(from: value)
        }
    }

    struct Flow: Decodable, Sendable { let id: String; let pollSecret: String }

    /// A picked passkey that the server has not checked yet.
    struct SignInProof: Sendable {
        fileprivate let flow: Flow
        fileprivate let challengeID: String
        fileprivate let credential: Credential
    }

    // MARK: Signing in

    /// Asks for a passkey on the system sheet. The sheet also offers one from a nearby phone when this device has none.
    @MainActor
    func signIn() async throws -> AuthSession {
        let flow = try await start(.login), proof: SignInProof
        do { proof = try await requestSignIn(flow) }
        catch {
            cancel(flow)
            throw error
        }
        return try await finishSignIn(proof)
    }

    /// Offers passkeys above the keyboard until one is picked or the task is canceled.
    @MainActor
    func autoFillSignIn() async throws -> SignInProof {
        var flow = try await start(.login), opened = ContinuousClock.now
        do {
            while true {
                do { return try await requestSignIn(flow, autoFillFor: .seconds(90)) }
                catch is PasskeyCeremony.Expired {
                    // Each challenge lives two minutes and each flow five; both are renewed before they run out.
                    if opened.duration(to: .now) > .seconds(170) {
                        cancel(flow)
                        flow = try await start(.login)
                        opened = .now
                    }
                }
            }
        } catch {
            cancel(flow)
            throw error
        }
    }

    func finishSignIn(_ proof: SignInProof) async throws -> AuthSession {
        do {
            let verified = try await verify(proof.flow, challengeID: proof.challengeID, proof.credential)
            guard let code = verified.code else { throw ChatError.http(400, "passkey_failed", "") }
            struct Poll: Decodable { let status: String; let token: String? }
            let poll: Poll = try await post("auth/passkeys/poll", ["id": proof.flow.id, "pollSecret": proof.flow.pollSecret, "code": code])
            guard poll.status == "complete", let token = poll.token else { throw ChatError.http(400, "passkey_failed", "") }
            return try await AuthService(baseURL: baseURL, client: client).session(token: token)
        } catch {
            cancel(proof.flow)
            throw error
        }
    }

    @MainActor
    private func requestSignIn(_ flow: Flow, autoFillFor lifetime: Duration? = nil) async throws -> SignInProof {
        struct Options: Decodable {
            struct Allowed: Decodable { let id: String }
            let challenge: String
            let rpId: String?
            let allowCredentials: [Allowed]?
        }
        let challenge: Challenge<Options> = try await post("auth/passkeys/options", ["flow": flow.id])
        guard challenge.options.rpId == Self.relyingParty, let bytes = Data(base64URL: challenge.options.challenge) else {
            throw Failure.cannotSignIn
        }
        let request = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: Self.relyingParty)
            .createCredentialAssertionRequest(challenge: bytes)
        request.userVerificationPreference = .required
        request.allowedCredentials = (challenge.options.allowCredentials ?? []).compactMap { Data(base64URL: $0.id) }
            .map { ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: $0) }
        guard let picked = try await PasskeyCeremony(failure: .cannotSignIn).run(request, autoFillFor: lifetime)
                as? ASAuthorizationPlatformPublicKeyCredentialAssertion,
              let authenticatorData = picked.rawAuthenticatorData, let signature = picked.signature else { throw Failure.cannotSignIn }
        return SignInProof(flow: flow, challengeID: challenge.id, credential: Credential(
            id: picked.credentialID.base64URL,
            authenticatorAttachment: picked.attachment == .crossPlatform ? "cross-platform" : "platform",
            response: .init(clientDataJSON: picked.rawClientDataJSON.base64URL, authenticatorData: authenticatorData.base64URL,
                            signature: signature.base64URL, userHandle: picked.userID?.base64URL)))
    }

    // MARK: The account's passkeys

    func list() async throws -> [Passkey] {
        struct List: Decodable { let passkeys: [Passkey] }
        let result: List = try await client.json(at: baseURL.appending(path: "account/passkeys"), token: token)
        return result.passkeys
    }

    /// A session older than 30 minutes needs the account password, or the server answers `password_required`.
    @MainActor
    func add(label: String, password: String?) async throws {
        let flow = try await start(.register, label: label, password: password)
        do {
            struct Options: Decodable {
                struct Party: Decodable { let id: String? }
                struct User: Decodable { let id: String; let name: String; let displayName: String? }
                struct Excluded: Decodable { let id: String }
                let challenge: String
                let rp: Party
                let user: User
                let excludeCredentials: [Excluded]?
            }
            let challenge: Challenge<Options> = try await post("auth/passkeys/options", ["flow": flow.id])
            let options = challenge.options
            guard options.rp.id == Self.relyingParty, let bytes = Data(base64URL: options.challenge),
                  let userID = Data(base64URL: options.user.id), !userID.isEmpty else { throw Failure.cannotAdd }
            // Accounts made with QQ can be without an email address.
            let name = [options.user.name, options.user.displayName ?? ""].first { !$0.isEmpty } ?? "Covey"
            let request = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: Self.relyingParty)
                .createCredentialRegistrationRequest(challenge: bytes, name: name, userID: userID)
            request.userVerificationPreference = .required
            request.excludedCredentials = (options.excludeCredentials ?? []).compactMap { Data(base64URL: $0.id) }
                .map { ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: $0) }
            guard let made = try await PasskeyCeremony(failure: .cannotAdd).run(request) as? ASAuthorizationPlatformPublicKeyCredentialRegistration,
                  let attestation = made.rawAttestationObject else { throw Failure.cannotAdd }
            do {
                _ = try await verify(flow, challengeID: challenge.id, Credential(
                    id: made.credentialID.base64URL,
                    authenticatorAttachment: made.attachment == .crossPlatform ? "cross-platform" : "platform",
                    response: .init(clientDataJSON: made.rawClientDataJSON.base64URL, attestationObject: attestation.base64URL,
                                    transports: ["hybrid", "internal"])))
            } catch let error as ChatError {
                // The server refused it, so the copy the system just saved could never sign in.
                guard case .http(let status, let code, _) = error, (400..<500).contains(status) else { throw error }
                await Self.forget(made.credentialID)
                throw code == "passkey_failed" ? Failure.cannotAdd : error
            }
        } catch {
            cancel(flow)
            throw error
        }
    }

    /// Without the password an older session is answered with `wrong_password`.
    func remove(_ passkey: Passkey, password: String?) async throws {
        struct Done: Decodable { let ok: Bool }
        do {
            let _: Done = try await client.json(at: baseURL.appending(path: "account/passkeys/" + passkey.id), method: "DELETE", token: token,
                                                body: JSONEncoder().encode(password.map { ["password": $0] } ?? [:]))
        } catch ChatError.http(404, "passkey_not_found", _) {
            // Already removed on another device.
        }
        if let id = Data(base64URL: passkey.id) { await Self.forget(id) }
    }

    /// Lets the password manager stop offering a passkey the server no longer knows. Before iOS 26 only the person can remove it, in the Passwords app.
    private static func forget(_ credentialID: Data) async {
        guard #available(iOS 26.0, *) else { return }
        try? await ASCredentialUpdater().reportUnknownPublicKeyCredential(relyingPartyIdentifier: relyingParty, credentialID: credentialID)
    }

    // MARK: Requests

    private enum Purpose: String { case login, register }

    private struct Challenge<Options: Decodable>: Decodable { let id: String; let options: Options }

    private struct Verified: Decodable { let verified: Bool; let code: String? }

    fileprivate struct Credential: Encodable, Sendable {
        struct Response: Encodable, Sendable {
            let clientDataJSON: String
            var authenticatorData: String?
            var signature: String?
            var userHandle: String?
            var attestationObject: String?
            var transports: [String]?
        }
        let id: String
        let rawId: String
        let type = "public-key"
        let authenticatorAttachment: String
        let clientExtensionResults: [String: String] = [:]
        let response: Response

        init(id: String, authenticatorAttachment: String, response: Response) {
            self.id = id; rawId = id; self.authenticatorAttachment = authenticatorAttachment; self.response = response
        }
    }

    private func start(_ purpose: Purpose, label: String? = nil, password: String? = nil) async throws -> Flow {
        var body = ["purpose": purpose.rawValue, "language": L10n.language.resolved().rawValue]
        body["label"] = label
        body["password"] = password
        return try await post("auth/passkeys/start", body, token: purpose == .register ? token : nil)
    }

    private func verify(_ flow: Flow, challengeID: String, _ credential: Credential) async throws -> Verified {
        struct Body: Encodable { let flow: String; let id: String; let response: Credential }
        let verified: Verified = try await client.json(at: baseURL.appending(path: "auth/passkeys/verify"), method: "POST",
                                                       body: JSONEncoder().encode(Body(flow: flow.id, id: challengeID, response: credential)))
        guard verified.verified else { throw ChatError.http(400, "passkey_failed", "") }
        return verified
    }

    /// A flow that did not finish is closed, so its challenge cannot be used later.
    private func cancel(_ flow: Flow) {
        Task.detached {
            struct Done: Decodable { let ok: Bool }
            _ = try? await self.post("auth/passkeys/cancel", ["id": flow.id, "pollSecret": flow.pollSecret]) as Done
        }
    }

    private func post<T: Decodable>(_ path: String, _ values: [String: String], token: String? = nil) async throws -> T {
        try await client.json(at: baseURL.appending(path: path), method: "POST", token: token, body: JSONEncoder().encode(values))
    }
}

/// One request on Apple's passkey sheet, or above the keyboard. Leaving it throws `CancellationError`.
@MainActor
private final class PasskeyCeremony: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    struct Expired: Error {}

    private let failure: PasskeyService.Failure
    /// Set before the controller that asks for it is made.
    private var window: UIWindow!
    private var controller: ASAuthorizationController?
    private var continuation: CheckedContinuation<ASAuthorizationCredential, Error>?

    init(failure: PasskeyService.Failure) { self.failure = failure }

    func run(_ request: ASAuthorizationRequest, autoFillFor lifetime: Duration? = nil) async throws -> ASAuthorizationCredential {
        try Task.checkCancellation()
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let active = scenes.filter { $0.activationState == .foregroundActive }
        guard let window = (active.isEmpty ? scenes : active).lazy.compactMap(\.keyWindow).first else { throw failure }
        self.window = window
        let controller = ASAuthorizationController(authorizationRequests: [request])
        controller.delegate = self
        controller.presentationContextProvider = self
        self.controller = controller
        let expiry = lifetime.map { lifetime in
            Task { [weak self] in
                try await Task.sleep(for: lifetime)
                self?.stop(Expired())
            }
        }
        defer { expiry?.cancel() }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                self.continuation = continuation
                if lifetime == nil { controller.performRequests() }
                else { controller.performAutoFillAssistedRequests() }
            }
        } onCancel: {
            Task { @MainActor in self.stop(CancellationError()) }
        }
    }

    private func stop(_ error: Error) {
        guard continuation != nil else { return }
        finish(.failure(error))
        controller?.cancel()
    }

    private func finish(_ result: Result<ASAuthorizationCredential, Error>) {
        continuation?.resume(with: result)
        continuation = nil
    }

    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor { window }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        finish(.success(authorization.credential))
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        switch (error as? ASAuthorizationError)?.code {
        case .canceled: finish(.failure(CancellationError()))
        case .matchedExcludedCredential: finish(.failure(PasskeyService.Failure.duplicate))
        case .deviceNotConfiguredForPasskeyCreation: finish(.failure(PasskeyService.Failure.notConfigured))
        default: finish(.failure(failure))
        }
    }
}

extension AuthService {
    var passkeys: PasskeyService { PasskeyService(client: client, baseURL: baseURL) }
}

extension AccountDataService {
    var passkeys: PasskeyService { PasskeyService(client: client, baseURL: baseURL, token: token) }
}
