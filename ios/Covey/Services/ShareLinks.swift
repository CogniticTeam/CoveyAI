import Foundation

/// Read-only share links (`/shares`, public page `/s/:id` on the account service). A link is a
/// snapshot of a conversation's visible text: only user and assistant messages, credential-shaped
/// text masked; reasoning, tools and attachments stay on the device. Matches Covey for desktop.
struct ShareLinkRecord: Decodable, Identifiable, Equatable, Sendable {
    let id: String
    let url: String
    let title: String
    let message_count: Int
    var views: Int?
    let created_at: Double
    var createdAt: Date { Date(timeIntervalSince1970: created_at / 1000) }
}

enum ShareSnapshot {
    struct Message: Encodable, Equatable { let role: String; let text: String }

    private static let secrets: [(String, String)] = [
        ("-----BEGIN [A-Z ]*PRIVATE KEY-----[\\s\\S]*?-----END [A-Z ]*PRIVATE KEY-----", "••••••"),
        ("\\b(?:sk|pk|rk)-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}", "••••••"),
        ("\\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}", "••••••"),
        ("\\bxox[abposr]-[A-Za-z0-9-]{10,}", "••••••"),
        ("\\b(?:AKIA|ASIA)[A-Z0-9]{16}\\b", "••••••"),
        ("\\bAIza[0-9A-Za-z_-]{30,}", "••••••"),
        ("\\beyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}", "••••••"),
        ("(?i)((?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|密码|口令|密钥)\\s*(?:[:=：]|是|为)\\s*)\\S{6,}", "$1••••••"),
    ]

    static func mask(_ text: String) -> String {
        secrets.reduce(text) { $0.replacingOccurrences(of: $1.0, with: $1.1, options: .regularExpression) }
    }

    /// Finished user and assistant messages with text, in order.
    static func messages(from messages: [ChatMessage]) -> [Message] {
        messages.compactMap { message in
            guard message.role == .user || message.role == .assistant, message.status != .streaming else { return nil }
            let text = message.text.trimmingCharacters(in: .whitespacesAndNewlines)
            return text.isEmpty ? nil : Message(role: message.role == .user ? "user" : "assistant", text: mask(text))
        }
    }
}

struct ShareLinkService: Sendable {
    let client: HTTPClient; let baseURL: URL; let token: String
    struct OK: Decodable { let ok: Bool }
    struct Body: Encodable { let title: String; let messages: [ShareSnapshot.Message]; let source = "ios" }
    struct List: Decodable { let shares: [ShareLinkRecord] }

    func create(title: String, messages: [ShareSnapshot.Message]) async throws -> ShareLinkRecord {
        try await client.json(at: baseURL.appending(path: "shares"), method: "POST", token: token,
                              body: JSONEncoder().encode(Body(title: title, messages: messages)), timeout: 30)
    }
    func list() async throws -> [ShareLinkRecord] {
        let list: List = try await client.json(at: baseURL.appending(path: "shares"), token: token)
        return list.shares
    }
    func revoke(_ id: String) async throws {
        let _: OK = try await client.json(at: baseURL.appending(path: "shares/" + id), method: "DELETE", token: token)
    }
}
