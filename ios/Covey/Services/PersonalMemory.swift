import Foundation

/// What Covey remembers of the person: a short profile, how they like replies, and facts they saved or Covey noted (see MemoryNotes).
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

    enum RememberResult: Equatable { case saved, duplicate, empty, secret, identity }

    static let fieldLimit = 1000
    static let itemLimit = 300
    /// Memories that came from desktop may be longer than ones typed here.
    static let syncedItemLimit = 2000
    /// Characters of remembered facts added to one prompt. The number of facts itself has no limit.
    static let promptBudget = 6000

    var enabled = true
    /// Whether Covey saves on its own what is worth remembering. Nil, as in data of older versions, means yes.
    var automatic: Bool?
    var savesAutomatically: Bool {
        get { enabled && automatic != false }
        set { automatic = newValue }
    }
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
    var prompt: String? { prompt(for: "") }

    /// `question` decides which facts go along once there are more than fit.
    func prompt(for question: String) -> String? {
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
        let lines = ordered.compactMap { item -> (item: Item, line: String)? in
            let line = Self.clean(item.text, limit: Self.syncedItemLimit)
            return line.isEmpty || Self.namesAppByOldName(line) ? nil : (item, "[\(Self.reference(item.id))] " + line)
        }
        // While everything fits, the prompt depends on the memory alone and the provider's cache holds.
        var chosen = Set(lines.indices)
        if lines.reduce(0, { $0 + $1.line.count }) > Self.promptBudget {
            let asked = Self.pairs(question)
            let rank = lines.map { entry -> (Int, Int, Date) in
                let always = entry.item.pinned == true ? 2 : entry.item.kind == "profile" ? 1 : 0
                return (asked.isEmpty ? 0 : Self.pairs(entry.item.text).intersection(asked).count, always, entry.item.updatedAt ?? entry.item.createdAt)
            }
            var used = 0
            chosen = []
            // Pinned ones first, then what the question touches, what is known about the person, and the newest.
            for index in lines.indices.sorted(by: {
                let left = rank[$0], right = rank[$1]
                if (left.1 == 2) != (right.1 == 2) { return left.1 == 2 }
                return (left.0, left.1, left.2) > (right.0, right.1, right.2)
            }) where used + lines[index].line.count <= Self.promptBudget {
                used += lines[index].line.count
                chosen.insert(index)
            }
        }
        let facts = lines.indices.filter(chosen.contains).map { lines[$0].line }
        if !facts.isEmpty { sections.append("<remembered_facts>\n" + facts.map { "- " + $0 }.joined(separator: "\n") + "\n</remembered_facts>") }
        return sections.isEmpty ? nil : sections.joined(separator: "\n")
    }

    /// Neighbouring letters, which works for languages with and without spaces between words.
    private static func pairs(_ text: String) -> Set<String> {
        let letters = Array(text.lowercased().prefix(4000))
        return Set(zip(letters, letters.dropFirst()).filter { ($0.isLetter || $0.isNumber) && ($1.isLetter || $1.isNumber) }.map { String([$0, $1]) })
    }

    mutating func remember(_ text: String) -> RememberResult {
        let value = Self.clean(text, limit: Self.itemLimit)
        guard !value.isEmpty else { return .empty }
        guard !Self.looksSecret(value) else { return .secret }
        guard !Self.looksLikeIdentityNumber(value) else { return .identity }
        guard !items.contains(where: { $0.text.caseInsensitiveCompare(value) == .orderedSame }) else { return .duplicate }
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
