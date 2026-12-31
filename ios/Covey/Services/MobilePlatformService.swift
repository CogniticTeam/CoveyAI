import Foundation

struct MobileEntitlements: Codable, Equatable, Sendable {
    var `internal`: Bool = false
    var unlimited: Bool = false
    var moderationExempt: Bool = false
}
struct MobilePolicyDecision: Decodable, Sendable {
    var allowed: Bool
    var closed: Bool
    var reason: String?
    var abuseCount: Int?
    var abuseTotal: Int?
    var unsafeCount: Int?
    var bannedUntil: Double?
}
struct AppleDeletionProof: Encodable, Sendable {
    let challengeID: String
    let identityToken: String
    let authorizationCode: String
}
struct AccountDeletionCapability: Decodable, Sendable {
    let appleRequired: Bool
    let revocationAvailable: Bool
    private let emailRequired: Bool?

    var requiresEmailCode: Bool { emailRequired ?? true }
}
struct MobilePlatformService: Sendable {
    let client: HTTPClient
    let baseURL: URL
    let token: String
    struct Receipt: Decodable { let ok: Bool }
    func entitlements() async throws -> MobileEntitlements { try await client.json(at: baseURL.appending(path: "mobile/entitlements"), token: token) }
    /// `earlier` are the user's messages before this one; they only help to understand it.
    func moderate(_ message: ChatMessage, earlier: [String] = [], conversationID: UUID) async throws -> MobilePolicyDecision {
        struct Body: Encodable { let conversationID: String; let messageID: String; let text: String; let earlier: [String]? }
        return try await client.json(at: baseURL.appending(path: "mobile/moderation"), method: "POST", token: token,
            body: JSONEncoder().encode(Body(conversationID: conversationID.uuidString, messageID: message.id.uuidString, text: message.text, earlier: earlier.isEmpty ? nil : earlier)), timeout: 45)
    }
    /// `content` is what is reported: the answer's text, or what identifies a picture.
    func report(conversationID: UUID, message: ChatMessage, category: String, comment: String, content: String? = nil) async throws {
        struct Body: Encodable { let conversationID: String; let messageID: String; let versionID: String; let category: String; let comment: String; let content: String }
        let _: Receipt = try await client.json(at: baseURL.appending(path: "mobile/reports"), method: "POST", token: token,
            body: JSONEncoder().encode(Body(conversationID: conversationID.uuidString, messageID: message.id.uuidString, versionID: message.replyVersionID.uuidString, category: category, comment: comment, content: content ?? message.text)))
    }
    func deletionCapability() async throws -> AccountDeletionCapability {
        try await client.json(at: baseURL.appending(path: "account/deletion/capability"), token: token)
    }
    func appleDeletionChallenge() async throws -> ProviderAuthChallenge {
        try await client.json(at: baseURL.appending(path: "account/deletion/apple/challenge"), method: "POST", token: token, body: Data("{}".utf8))
    }
    func sendDeletionCode() async throws {
        let receipt: Receipt = try await client.json(at: baseURL.appending(path: "account/deletion/code"), method: "POST", token: token, body: Data("{}".utf8))
        guard receipt.ok else { throw ChatError.invalidResponse(L10n.text("验证码发送失败，请重试。")) }
    }
    func deleteAccount(code: String, appleProof: AppleDeletionProof? = nil, qqAccessToken: String? = nil) async throws {
        struct Body: Encodable {
            let confirmation = "DELETE"
            let code: String
            let appleProof: AppleDeletionProof?
            let qqAccessToken: String?
        }
        let body = try JSONEncoder().encode(Body(code: code, appleProof: appleProof, qqAccessToken: qqAccessToken))
        let _: Receipt = try await client.json(at: baseURL.appending(path: "account"), method: "DELETE", token: token, body: body)
    }
}
