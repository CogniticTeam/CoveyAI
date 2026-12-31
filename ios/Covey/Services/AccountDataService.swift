import Foundation

struct AccountDevice: Decodable, Identifiable, Sendable { let id: String; let name: String; let platform: String; let updated_at: Double }
struct AccountQuotaOverview: Decodable, Sendable {
    struct Subscription: Decodable, Sendable {
        let planId: String
        let name: String?
        let expiresAt: String
        let source: String?
        var promotionId: String? = nil

        /// Free time-limited access every account receives, not something the person bought.
        var isPromotion: Bool { source == "promotion" }
    }

    struct Window: Decodable, Identifiable, Sendable {
        let key: String
        let remainingPercent: Double
        let resetAt: String?

        var id: String { key }

        /// 0...1 in whole percent. A window in use never reads as full, and one with anything left never reads as empty.
        var remainingShare: Double {
            guard remainingPercent > 0 else { return 0 }
            guard remainingPercent < 100 else { return 1 }
            return min(99, max(1, remainingPercent.rounded())) / 100
        }
    }

    struct Card: Decodable, Identifiable, Sendable {
        let id: String
        let expires_at: Double
        let status: String
    }

    /// Sent while the allowance is used up: the one official model that still answers, without thinking and without charge.
    struct UsedUp: Decodable, Equatable, Sendable {
        let model: String
        /// Set once today's free answers are used up as well: when they come back.
        var until: String? = nil
    }

    let subscription: Subscription?
    let workAllowed: Bool?
    var usedUp: UsedUp? = nil
    let windows: [Window]
    let cards: [Card]

    var hasWorkAccess: Bool {
        workAllowed ?? (subscription.map { ["pro", "max5", "max20", "ultra", "ultrax"].contains($0.planId) } ?? false)
    }

    var workWindows: [Window] { hasWorkAccess ? windows : [] }
}

/// How many times one plan's allowance is another's, over every window both have. Never overstated: when the
/// windows differ or do not divide evenly, `times` is the lower bound and `isExact` is false.
struct AllowanceMultiple: Equatable, Sendable {
    let times: Int
    let isExact: Bool

    init?(of limits: [String: Int], over base: [String: Int]) {
        let base = base.filter { limits[$0.key] != nil }
        guard !base.isEmpty, base.values.allSatisfy({ $0 > 0 }) else { return nil }
        let ratios = base.map { Double(limits[$0.key] ?? 0) / Double($0.value) }
        guard let least = ratios.min(), least >= 1 else { return nil }
        times = Int(least)
        let floor = Double(times)
        isExact = ratios.allSatisfy { $0 == floor }
    }
}

struct AccountDataService: Sendable {
    let client: HTTPClient; let baseURL: URL; let token: String
    struct OK: Decodable { let ok: Bool }

    /// A one-time WebSocket address for this account's live events (ticket valid for 30 seconds).
    func accountEventsURL() async throws -> URL {
        struct Ticket: Decodable { let ticket: String }
        let result: Ticket = try await client.json(
            at: baseURL.appending(path: "account/events-ticket").appending(queryItems: [.init(name: "platform", value: "app")]),
            method: "POST", token: token, body: Data("{}".utf8))
        guard var components = URLComponents(url: baseURL.appending(path: "account/events"), resolvingAgainstBaseURL: false) else {
            throw ChatError.invalidURL
        }
        components.scheme = components.scheme == "http" ? "ws" : "wss"
        components.queryItems = [.init(name: "ticket", value: result.ticket)]
        guard let url = components.url else { throw ChatError.invalidURL }
        return url
    }

    func quota() async throws -> AccountQuotaOverview {
        try await client.json(at: baseURL.appending(path: "quota/overview"), token: token)
    }

    struct PurchaseBinding: Decodable, Sendable {
        let appAccountToken: UUID
        let subscription: AccountQuotaOverview.Subscription?
    }

    /// Where the account has a plan. A plan bought on Desktop and an App Store subscription exclude each other.
    struct PlanChannels: Decodable, Equatable, Sendable {
        struct Plan: Decodable, Equatable, Sendable {
            let plan: String
            let expiresAt: Double
            /// Bought in the App Store while a Desktop plan runs: not in use until that one ends.
            var inactive: Bool? = nil

            var expiry: Date { Date(timeIntervalSince1970: expiresAt / 1000) }
        }
        let desktop: Plan?
        let appStore: Plan?
    }

    func planChannels() async throws -> PlanChannels {
        try await client.json(at: baseURL.appending(path: "billing/channels"), token: token)
    }

    struct StoreSync: Decodable, Sendable {
        let ok: Bool
        let subscription: AccountQuotaOverview.Subscription?
        let sandboxPlan: String?
    }

    struct DesktopQRDetails: Decodable, Equatable, Sendable {
        let code: String
        let provider: String?
        let canApprove: Bool?

        var providerName: String? {
            switch provider {
            case "apple": "Apple"
            case "google": "Google"
            case "github": "GitHub"
            case "qq": "QQ"
            default: nil
            }
        }
    }

    func inspectDesktopQR(_ scanToken: String) async throws -> DesktopQRDetails {
        try await client.json(at: baseURL.appending(path: "auth/desktop-qr/inspect"), method: "POST", token: token,
                              body: JSONEncoder().encode(["scanToken": scanToken]))
    }

    func approveDesktopQR(_ scanToken: String) async throws {
        let result: OK = try await client.json(at: baseURL.appending(path: "auth/desktop-qr/approve"), method: "POST", token: token,
                                               body: JSONEncoder().encode(["scanToken": scanToken]))
        guard result.ok else { throw ChatError.invalidResponse(L10n.text("未能允许 Desktop 登录。请刷新二维码后重新扫描。")) }
    }

    func appStoreAccountToken() async throws -> PurchaseBinding {
        try await client.json(at: baseURL.appending(path: "billing/app-store/account-token"),
                              method: "POST", token: token)
    }

    @discardableResult
    func syncAppStoreTransaction(_ signedTransaction: String) async throws -> StoreSync {
        let response: StoreSync = try await client.json(
            at: baseURL.appending(path: "billing/app-store/transactions"), method: "POST", token: token,
            body: JSONEncoder().encode(["signedTransaction": signedTransaction]), timeout: 30
        )
        guard response.ok else { throw ChatError.invalidResponse(L10n.text("订阅暂未同步，请使用恢复购买重试。")) }
        return response
    }

    func useQuotaResetCard(_ id: String) async throws {
        let result: OK = try await client.json(
            at: baseURL.appending(path: "quota/cards/use"), method: "POST", token: token,
            body: JSONEncoder().encode(["cardId": id])
        )
        guard result.ok else { throw ChatError.invalidResponse(L10n.text("额度重置失败，请重试。")) }
    }

    func devices() async throws -> [AccountDevice] {
        struct List: Decodable { let devices: [AccountDevice] }
        let result: List = try await client.json(at: baseURL.appending(path: "mobile/devices"), token: token); return result.devices
    }
    func registerDevice(id: String, name: String, platform: String, pushToken: String? = nil, pushEnvironment: String? = nil) async throws {
        struct Body: Encodable { let id: String; let name: String; let platform: String; let token: String?; let pushEnvironment: String? }
        let _: OK = try await client.json(at: baseURL.appending(path: "mobile/devices"), method: "POST", token: token, body: JSONEncoder().encode(Body(id: id,name: name,platform: platform,token: pushToken,pushEnvironment: pushEnvironment)))
    }
    func logoutDevice(_ id: String) async throws {
        guard id.range(of: "^[a-zA-Z0-9_-]{1,100}$", options: .regularExpression) != nil else { throw ChatError.invalidURL }
        let _: OK = try await client.json(at: baseURL.appending(path: "mobile/devices/" + id), method: "DELETE", token: token)
    }
    func logoutAll() async throws {
        let _: OK = try await client.json(at: baseURL.appending(path: "mobile/devices/logout-all"), method: "POST", token: token, body: Data("{}".utf8))
    }
}

/// A message from Covey in the account inbox. `platform=app` limits the list to messages meant for the app.
struct AccountMessage: Decodable, Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let body: String
    let created_at: String
    var read_at: String?
    let source_language: String?

    var isUnread: Bool { read_at == nil }
    var date: Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: created_at) ?? ISO8601DateFormatter().date(from: created_at)
    }
}

struct AccountMessagePage: Decodable, Sendable {
    let messages: [AccountMessage]
    let unread: Int
    let nextOffset: Int?
    /// What the service can translate a message into. Older releases of it do not say.
    var translationLanguages: [String]? = nil
}

struct AccountMessageTranslation: Decodable, Sendable {
    let translated: Bool
    let title: String?
    let body: String?
}

extension AccountDataService {
    private func inboxURL(_ path: String, _ items: [URLQueryItem] = []) -> URL {
        baseURL.appending(path: path).appending(queryItems: [.init(name: "platform", value: "app")] + items)
    }

    func messages(offset: Int = 0) async throws -> AccountMessagePage {
        try await client.json(at: inboxURL("account/messages", [.init(name: "offset", value: String(offset))]), token: token)
    }

    func markMessagesRead(_ ids: [String]) async throws {
        struct Body: Encodable { let ids: [String] }
        let _: OK = try await client.json(at: inboxURL("account/messages/read"), method: "POST", token: token,
                                          body: JSONEncoder().encode(Body(ids: Array(ids.prefix(50)))))
    }

    /// Server-side translation into the interface language; cached on the server per message.
    func translateMessage(_ id: String, to targetLanguage: String) async throws -> AccountMessageTranslation {
        struct Body: Encodable { let id: String; let targetLanguage: String }
        return try await client.json(at: inboxURL("account/messages/translate"), method: "POST", token: token,
                                     body: JSONEncoder().encode(Body(id: id, targetLanguage: targetLanguage)), timeout: 75)
    }
}

/// The code Covey for desktop shows on its sign-in page.
enum DesktopQRCode {
    static let prefix = "tora://desktop-login/"

    static func token(from payload: String) -> String? {
        guard payload.hasPrefix(prefix) else { return nil }
        let token = payload.dropFirst(prefix.count)
        guard token.utf8.count == 64, token.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { return nil }
        return String(token)
    }
}
