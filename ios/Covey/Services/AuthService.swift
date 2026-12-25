import Foundation
import CryptoKit

struct AuthSession: Codable, Sendable {
    let token: String
    let profile: AccountProfile
}

struct RecentPasswordAccount: Codable, Equatable, Sendable {
    let id: Int
    let email: String
    let displayName: String
}

enum EmailPurpose: String {
    case login, signup, reset
}

struct ProviderAuthChallenge: Decodable, Sendable {
    let id: String
    let nonce: String
    let expires_at: Double

    var isValid: Bool {
        id.utf8.count == 64 && nonce.utf8.count == 64 && expires_at.isFinite && expires_at > 0
    }

    var nonceHash: String {
        SHA256.hash(data: Data(nonce.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}

struct FederatedRegistration: Sendable {
    let token: String
    let baseURL: URL
    var requiresEmailVerification = false
    var allowsEmailVerification = false
}

enum FederatedAuthResult: Sendable {
    case authenticated(AuthSession)
    case registration(FederatedRegistration)
}

struct AppleAccountLink: Decodable, Equatable, Sendable {
    let linked: Bool
    let email: String?
}

struct AuthService: Sendable {
    let baseURL: URL
    let client: HTTPClient

    func appleChallenge(linking: Bool, token: String?) async throws -> ProviderAuthChallenge {
        try await post("auth/apple/challenge", ["intent": linking ? "link" : "login"], token: token)
    }

    func appleSignIn(identityToken: String, challengeID: String) async throws -> FederatedAuthResult {
        try await federatedSignIn("auth/apple/login", ["identity_token": identityToken, "challenge_id": challengeID])
    }

    func googleChallenge() async throws -> ProviderAuthChallenge {
        do {
            let challenge: ProviderAuthChallenge = try await post("auth/google/challenge", [:])
            guard challenge.isValid else { throw ChatError.invalidResponse("") }
            return challenge
        } catch ChatError.http(404, _, _) {
            throw ChatError.http(404, "google_unavailable", "")
        }
    }

    func googleSignIn(identityToken: String, challengeID: String) async throws -> FederatedAuthResult {
        do {
            return try await federatedSignIn("auth/google/login", ["identity_token": identityToken, "challenge_id": challengeID])
        } catch ChatError.http(404, _, _) {
            throw ChatError.http(404, "google_unavailable", "")
        }
    }

    func beginGitHubSignIn() async throws -> GitHubAuthFlow {
        let flow: GitHubAuthFlow = try await post("auth/github/start", [:])
        guard flow.isValid else { throw GitHubAuthFlow.invalidAuthorization }
        return flow
    }

    func completeGitHubSignIn(_ flow: GitHubAuthFlow, callback: URL) async throws -> FederatedAuthResult {
        let code = try flow.authorizationCode(from: callback)
        return try await federatedSignIn("auth/github/login", ["state": flow.state, "handoff_token": flow.handoff_token, "code": code])
    }

    func qqSignIn(accessToken: String) async throws -> FederatedAuthResult {
        do {
            return try await federatedSignIn("auth/qq/login", [
                "access_token": accessToken, "supports_optional_email": "true"
            ])
        } catch ChatError.http(404, _, _) {
            throw ChatError.http(404, "qq_unavailable", "")
        }
    }

    func sendQQRegistrationCode(_ registration: FederatedRegistration, email: String) async throws {
        guard registration.baseURL == baseURL,
              registration.requiresEmailVerification || registration.allowsEmailVerification else { throw CancellationError() }
        let result: OKResponse = try await post("auth/qq/email-code", [
            "registration_token": registration.token, "email": email
        ])
        guard result.ok else { throw ChatError.invalidResponse("") }
    }

    func completeRegistration(_ registration: FederatedRegistration, username: String, avatar: String? = nil,
                              email: String = "", code: String = "") async throws -> AuthSession {
        guard registration.baseURL == baseURL else { throw CancellationError() }
        var values = ["registration_token": registration.token, "username": username]
        if let avatar { values["avatar"] = avatar }
        if registration.requiresEmailVerification || (registration.allowsEmailVerification && !email.isEmpty) {
            values["email"] = email
            values["code"] = code
        }
        let response: TokenResponse = try await post("auth/federated/register", values)
        return try await session(token: response.token)
    }

    private func federatedSignIn(_ path: String, _ values: [String: String]) async throws -> FederatedAuthResult {
        let response: FederatedTokenResponse = try await post(path, values)
        switch (response.token, response.registration_token) {
        case (let token?, nil):
            return .authenticated(try await session(token: token))
        case (nil, let token?) where token.utf8.count == 64 && token.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }):
            return .registration(FederatedRegistration(token: token, baseURL: baseURL,
                                                       requiresEmailVerification: response.requires_email_verification == true,
                                                       allowsEmailVerification: response.allows_email_verification == true))
        default:
            throw ChatError.credentials
        }
    }

    func linkApple(identityToken: String, challengeID: String, token: String) async throws -> AppleAccountLink {
        try await post("auth/apple/link", ["identity_token": identityToken, "challenge_id": challengeID], token: token)
    }

    func appleAccount(token: String) async throws -> AppleAccountLink {
        try await client.json(at: baseURL.appending(path: "auth/apple"), token: token)
    }

    func signIn(account: String, password: String) async throws -> AuthSession {
        let result: TokenResponse = try await post("auth/login", ["account": account, "password": password])
        return try await session(token: result.token)
    }

    func accountExists(_ account: String) async throws -> Bool {
        struct Result: Decodable { let registered: Bool }
        let result: Result = try await post("auth/check", ["account": account])
        return result.registered
    }

    func sendCode(email: String, purpose: EmailPurpose) async throws {
        let result: OKResponse = try await post("auth/email-code", ["email": email, "purpose": purpose.rawValue])
        guard result.ok else { throw ChatError.invalidResponse(L10n.text("验证码发送失败，请重试。")) }
    }

    func emailLogin(email: String, code: String) async throws -> AuthSession {
        let result: TokenResponse = try await post("auth/email-login", ["email": email, "code": code])
        return try await session(token: result.token)
    }

    func signUp(email: String, username: String, avatar: String? = nil, code: String, password: String) async throws -> AuthSession {
        var values = ["email": email, "username": username, "code": code, "password": password]
        if let avatar { values["avatar"] = avatar }
        let result: TokenResponse = try await post("auth/signup", values)
        return try await session(token: result.token)
    }

    func resetPassword(email: String, code: String, password: String) async throws {
        let proof: ResetResponse = try await post("auth/reset-verify", ["email": email, "code": code])
        let result: OKResponse = try await post("auth/reset-password", ["email": email, "resetToken": proof.resetToken, "password": password])
        guard result.ok else { throw ChatError.invalidResponse(L10n.text("重置未完成，请重新验证。")) }
    }

    func session(token: String) async throws -> AuthSession {
        guard !token.isEmpty, token.count <= 1024, token.rangeOfCharacter(from: .whitespacesAndNewlines) == nil else {
            throw ChatError.invalidResponse(L10n.text("登录凭据无效，请重新登录。"))
        }
        let profile: AccountProfile = try await client.json(at: baseURL.appending(path: "auth/me"), token: token)
        guard profile.id > 0, !profile.email.isEmpty || AuthInputPolicy.username(profile.username ?? "") != nil else {
            throw ChatError.invalidResponse(L10n.text("账号信息无效，请更新登录服务。"))
        }
        return AuthSession(token: token, profile: profile)
    }

    func logout(token: String) async throws {
        let result: OKResponse = try await post("auth/logout", [:], token: token)
        guard result.ok else { throw ChatError.invalidResponse(L10n.text("服务端退出未确认。")) }
    }

    func catalog(token: String) async throws -> OfficialCatalog {
        try await client.json(at: baseURL.appending(path: "tochat/quota"), token: token)
    }

    func mobileModelCatalog(token: String) async throws -> OfficialCatalog {
        try await client.json(at: baseURL.appending(path: "mobile/official-models"), token: token, timeout: 5)
    }

    private func post<T: Decodable>(_ path: String, _ values: [String: String], token: String? = nil) async throws -> T {
        try await client.json(at: baseURL.appending(path: path), method: "POST", token: token, body: JSONEncoder().encode(values))
    }
}

private struct TokenResponse: Decodable { let token: String }
private struct FederatedTokenResponse: Decodable {
    let token: String?
    let registration_token: String?
    let requires_email_verification: Bool?
    let allows_email_verification: Bool?
}
private struct OKResponse: Decodable { let ok: Bool }
private struct ResetResponse: Decodable { let resetToken: String }
