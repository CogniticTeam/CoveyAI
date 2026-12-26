import Foundation

/// What the person asked Covey to remember: a short profile, how they like replies, and saved facts.
/// Kept on this iPhone for the current account and added to the system prompt only while enabled.
struct PersonalMemory: Codable, Equatable, Sendable {
    struct Item: Codable, Equatable, Identifiable, Sendable {
        /// A string: memories that came from desktop, when they were still synced, have ids of its form.
        /// Items saved by older builds stored a UUID, which decodes as its uppercase string.
        var id = UUID().uuidString
        var text: String
        var createdAt = Date()
        /// Set on edit; older items only have `createdAt`.
        var updatedAt: Date?
        /// Set on memories that came from desktop.
        var kind: String?
        var pinned: Bool?
        var source: String?
    }

    enum RememberResult: Equatable { case saved, duplicate, full, empty, secret }

    static let fieldLimit = 1000
    static let itemLimit = 300
    /// Memories that came from desktop may be longer than ones typed here.
    static let syncedItemLimit = 2000
    static let maximumItems = 200
    /// Characters of remembered facts added to one prompt (pinned first, then newest).
    static let promptBudget = 6000

    var enabled = true
    var about = ""
    var style = ""
    var items: [Item] = []
    var aboutUpdatedAt: Date?
    var styleUpdatedAt: Date?

    var isEmpty: Bool {
        about.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && style.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && items.isEmpty
    }

    /// The block appended to the system prompt, or nil when off or empty.
    var prompt: String? {
        guard enabled else { return nil }
        var sections: [String] = []
        let about = Self.clean(about, limit: Self.fieldLimit)
        let style = Self.clean(style, limit: Self.fieldLimit)
        if !about.isEmpty { sections.append("<about_user>\n" + about + "\n</about_user>") }
        if !style.isEmpty { sections.append("<response_preferences>\n" + style + "\n</response_preferences>") }
        let ordered = items.enumerated().sorted { lhs, rhs in
            let left = lhs.element.pinned == true, right = rhs.element.pinned == true
            return left != right ? left : lhs.offset < rhs.offset
        }.map(\.element)
        var facts: [String] = []
        var used = 0
        for item in ordered {
            let line = Self.clean(item.text, limit: Self.syncedItemLimit)
            guard !line.isEmpty, !Self.namesAppByOldName(line) else { continue }
            if used + line.count > Self.promptBudget { continue }
            used += line.count
            facts.append(line)
        }
        if !facts.isEmpty { sections.append("<remembered_facts>\n" + facts.map { "- " + $0 }.joined(separator: "\n") + "\n</remembered_facts>") }
        return sections.isEmpty ? nil : sections.joined(separator: "\n")
    }

    mutating func remember(_ text: String, limit: Int = maximumItems) -> RememberResult {
        let value = Self.clean(text, limit: Self.itemLimit)
        guard !value.isEmpty else { return .empty }
        guard !Self.looksSecret(value) else { return .secret }
        guard !items.contains(where: { $0.text.caseInsensitiveCompare(value) == .orderedSame }) else { return .duplicate }
        guard items.count < min(limit, Self.maximumItems) else { return .full }
        items.append(Item(text: value))
        return .saved
    }

    /// Trims, caps length and removes tag delimiters so saved text cannot close the prompt's sections.
    static func clean(_ text: String, limit: Int) -> String {
        String(text.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "<", with: "‹")
            .replacingOccurrences(of: ">", with: "›")
            .prefix(limit))
    }

    /// The app and its assistant were called CoCode, Corey and Tora before Covey. A fact from those days ("the app is
    /// called Tora", often distilled on the Mac and synced here) is dated, and a model repeats what it is told to
    /// remember, so it is left out of the prompt. It stays in the person's list. Mentions of a repository or folder
    /// are kept. The same rule as `packages/core/src/product-name.js`.
    static func namesAppByOldName(_ text: String) -> Bool {
        let value = text.precomposedStringWithCompatibilityMapping
        return oldNameRules.contains { $0.firstMatch(in: value, range: NSRange(value.startIndex..., in: value)) != nil }
    }

    private static let oldNameRules: [NSRegularExpression] = {
        let old = #"(?:ToraAI|Tora|CoCode|Corey)(?![A-Za-z0-9_/-]|\.[A-Za-z0-9_])"#
        let own = #"(?:应用程序|应用|應用程式|應用|软件|軟體|產品|产品|助手|助理|(?<![A-Za-z0-9_])(?:app|application|assistant|product)(?![A-Za-z0-9_]))"#
        let called = #"(?:名字|名称|名稱|名为|名為|名|叫做|叫|称为|稱為|是|(?<![A-Za-z0-9_])(?:named?|called|is)(?![A-Za-z0-9_]))"#
        let gap = #"[^。.;；\n]"#
        let patterns = [
            own + gap + "{0,12}" + called + gap + "{0,8}" + old,
            #"(?<![A-Za-z0-9_./~-])"# + old + #"["”」』]?\s*(?:是|为|為|(?<![A-Za-z0-9_])is(?![A-Za-z0-9_]))\s*(?:当前|當前|本|这个|這個|该|(?:the|this)(?![A-Za-z0-9_]))?(?:的|\s|(?:name|of|the|this)(?![A-Za-z0-9_])){0,8}"# + own,
        ]
        return patterns.compactMap { try? NSRegularExpression(pattern: $0, options: .caseInsensitive) }
    }()

    /// Credential-shaped text (API keys, tokens, private keys, "password: …") is never kept.
    static func looksSecret(_ text: String) -> Bool {
        let patterns = [
            "-----BEGIN [A-Z ]*PRIVATE KEY-----",
            "\\b(?:sk|pk|rk)-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}",
            "\\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}",
            "\\bxox[abposr]-[A-Za-z0-9-]{10,}",
            "\\b(?:AKIA|ASIA)[A-Z0-9]{16}\\b",
            "\\bAIza[0-9A-Za-z_-]{30,}",
            "\\beyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}",
            "(?i)(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|密码|口令|密钥)\\s*(?:[:=：]|是|为)\\s*\\S{6,}",
        ]
        return patterns.contains { text.range(of: $0, options: .regularExpression) != nil }
    }

    /// Copy of `self` with edit times set for what changed since `old` (a local edit).
    func stamped(after old: PersonalMemory, at now: Date = Date()) -> PersonalMemory {
        var next = self
        if next.about != old.about { next.aboutUpdatedAt = now }
        if next.style != old.style { next.styleUpdatedAt = now }
        let previous = Dictionary(old.items.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        for index in next.items.indices {
            guard let before = previous[next.items[index].id] else { continue }
            if before.text != next.items[index].text || before.pinned != next.items[index].pinned { next.items[index].updatedAt = now }
        }
        return next
    }
}
