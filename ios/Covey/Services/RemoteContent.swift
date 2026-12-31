import Foundation

/// Texts, links and names that change without a new version: `GET /mobile/content` of the account service.
/// It only says what differs from the app, so without an answer the app's own words stay.
/// Only the texts listed in RemoteContentKeys.json can be changed, as plain text with the same placeholders. Nothing here
/// decides what an account may do, and App Store prices always come from StoreKit.
struct RemoteContent: Decodable, Equatable, Sendable {
    struct Plans: Decodable, Equatable, Sendable {
        var recommended: String?
        var names: [String: String] = [:]
        /// What each plan includes as the service counts it now, to compare plans with. Never shown as a number.
        var credits: [String: [String: Int]] = [:]

        private enum Keys: String, CodingKey { case recommended, names, credits }
        init() {}
        init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: Keys.self)
            recommended = try? values.decode(String.self, forKey: .recommended)
            names = ((try? values.decode([String: String].self, forKey: .names)) ?? [:]).filter { RemoteContent.isPlain($0.value, limit: 60) }
            credits = ((try? values.decode([String: [String: Int]].self, forKey: .credits)) ?? [:]).filter { !$0.value.isEmpty && $0.value.values.allSatisfy { $0 > 0 } }
        }
    }

    static let schema = 1
    var revision = 0
    /// As the service names it; see `code(for:)`.
    var language = ""
    var texts: [String: String] = [:]
    /// Of consent texts only: which wording this is.
    var versions: [String: String] = [:]
    var lists: [String: [String]] = [:]
    var links: [String: String] = [:]
    var plans = Plans()
    var models: [String: String] = [:]

    private enum Keys: String, CodingKey { case schema, revision, language, texts, versions, lists, links, plans, models }
    init() {}
    /// Fields and texts this version does not know, and whatever is not as expected, are left out; the rest counts.
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: Keys.self)
        guard try values.decode(Int.self, forKey: .schema) == Self.schema else {
            throw DecodingError.dataCorruptedError(forKey: .schema, in: values, debugDescription: "Unknown schema")
        }
        revision = try values.decode(Int.self, forKey: .revision)
        language = try values.decode(String.self, forKey: .language)
        texts = ((try? values.decode([String: String].self, forKey: .texts)) ?? [:]).filter { Self.fits($0.value, key: $0.key) }
        // A consent text that is not shown must not be the one that counts as agreed to.
        let refused = Set(((try? values.decode([String: String].self, forKey: .texts)) ?? [:]).keys).subtracting(texts.keys)
        versions = ((try? values.decode([String: String].self, forKey: .versions)) ?? [:])
            .filter { Self.known.contains($0.key) && !refused.contains($0.key) && $0.value.count == 12 && $0.value.allSatisfy(\.isHexDigit) }
        lists = ((try? values.decode([String: [String]].self, forKey: .lists)) ?? [:])
            .filter { (1...40).contains($0.value.count) && $0.value.allSatisfy { Self.isPlain($0, limit: 200) } }
        links = (try? values.decode([String: String].self, forKey: .links)) ?? [:]
        plans = (try? values.decode(Plans.self, forKey: .plans)) ?? Plans()
        models = ((try? values.decode([String: String].self, forKey: .models)) ?? [:]).filter { Self.isPlain($0.value, limit: 60) }
    }

    // MARK: What the app accepts

    private static let known: Set<String> = {
        guard let url = Bundle.main.url(forResource: "RemoteContentKeys", withExtension: "json"), let data = try? Data(contentsOf: url) else { return [] }
        return Set((try? JSONDecoder().decode([String].self, from: data)) ?? [])
    }()

    private static func isPlain(_ text: String, limit: Int) -> Bool {
        text.count <= limit && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private static func fits(_ text: String, key: String) -> Bool {
        guard known.contains(key), isPlain(text, limit: 5000) else { return false }
        let count = (1...9).filter { key.contains("%\($0)$@") }.count
        return count == 0 || L10n.validFormat(text, arguments: count)
    }

    /// Only Covey's own pages, and its project on GitHub.
    private static func safeLink(_ value: String) -> URL? {
        guard let parts = URLComponents(string: value), parts.scheme == "https", parts.user == nil, parts.password == nil, parts.port == nil,
              let host = parts.host?.lowercased() else { return nil }
        let own = ["cogniticteam.com", "www.cogniticteam.com", "status.cogniticteam.com", "cogniticteam.com.cn", "www.cogniticteam.com.cn"].contains(host)
        return own || (host == "github.com" && parts.path.hasPrefix("/CogniticTeam/")) ? parts.url : nil
    }

    static func code(for language: AppLanguage) -> String {
        let language = language.resolved()
        return language == .englishUS ? "en" : language.rawValue
    }

    // MARK: What is shown now

    private final class State: @unchecked Sendable {
        let lock = NSLock()
        var content = RemoteContent()
    }
    private static let state = State()
    static var current: RemoteContent { state.lock.withLock { state.content } }

    static func show(_ content: RemoteContent) {
        state.lock.withLock { state.content = content }
        L10n.replace(content.texts, for: content.language)
    }

    static func link(_ name: String, _ own: String) -> URL {
        current.links[name].flatMap(safeLink) ?? URL(string: own)!
    }
    static var supportEmail: String {
        guard let address = current.links["supportEmail"], address.count <= 100, address.hasSuffix("@cogniticteam.com"),
              address.dropLast("@cogniticteam.com".count).allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || "._-".contains($0)) }),
              address.first != "@" else { return "support@cogniticteam.com" }
        return address
    }
    static func modelName(_ id: String) -> String? { current.models[id] }
    static func list(_ name: String) -> [String]? {
        let content = current
        return content.language == code(for: L10n.language) ? content.lists[name] : nil
    }
    /// Goes behind the id an agreement is kept under. The built-in wording adds nothing, so earlier answers count; another
    /// wording has another id and is asked about again.
    static func consentID(_ id: String, wording key: String) -> String {
        current.versions[key].map { id + "@" + $0 } ?? id
    }
}

/// The last good answer, one file for each language, so that the next start shows it at once and also offline.
struct RemoteContentStore: Sendable {
    private struct Saved: Codable { var etag: String?; var body: Data }
    var root = URL.applicationSupportDirectory.appending(path: "Covey/remote-content")

    private func file(_ code: String) -> URL { root.appending(path: code + ".json") }
    private func saved(_ code: String) -> Saved? {
        (try? Data(contentsOf: file(code))).flatMap { try? JSONDecoder().decode(Saved.self, from: $0) }
    }

    func load(_ code: String) -> RemoteContent? {
        saved(code).flatMap { try? JSONDecoder().decode(RemoteContent.self, from: $0.body) }
    }

    /// Nil when nobody answers, when nothing has changed, or when the answer cannot be read: what is shown stays.
    func refresh(_ code: String, serviceBases: [String], client: HTTPClient) async -> RemoteContent? {
        let known = saved(code)
        for base in serviceBases {
            guard !Task.isCancelled, let service = try? CoveyServiceEdition.serviceBaseURL(base) else { continue }
            let address = service.appending(path: "mobile/content").appending(queryItems: [
                URLQueryItem(name: "platform", value: "ios"), URLQueryItem(name: "language", value: code)])
            // The same for everybody, so no session goes with it.
            guard let (data, response) = try? await client.response(at: address, headers: known?.etag.map { ["If-None-Match": $0] } ?? [:],
                                                                    maxBytes: 400_000, rejectRedirects: true, timeout: 8) else { continue }
            if response.statusCode == 304 { return nil }
            guard response.statusCode == 200, let content = try? JSONDecoder().decode(RemoteContent.self, from: data), content.language == code else { continue }
            try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            if let record = try? JSONEncoder().encode(Saved(etag: response.value(forHTTPHeaderField: "ETag"), body: data)) {
                try? record.write(to: file(code), options: .atomic)
            }
            return content
        }
        return nil
    }
}
