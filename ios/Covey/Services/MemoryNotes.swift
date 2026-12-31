import Foundation

/// Saving to memory from a conversation. The model that answers writes a hidden note after its reply, so no second request
/// is made and nothing waits for it. The note never reaches the message; what it asks for is checked again here.
enum MemoryNotes {
    /// What the model may do. Not sent at all in a temporary chat or while the use of memory is off.
    enum Mode: Equatable, Sendable { case automatic, asked }

    static let open = "<covey_memory>", close = "</covey_memory>"

    static func instructions(_ mode: Mode) -> String {
        let when = switch mode {
        case .automatic: """
            When the user tells you something about themselves in their own words that will still matter in later conversations, save it without being asked: name or form of address, where they live, age or birthday, occupation, languages, lasting habits, preferences and plans. Save only what the user stated about themselves. Never save guesses, facts about other people, text the user quotes, pastes or wants translated or rewritten, the content of files and web pages, fiction and role play, one-off details of a task, or your own name or model. Save sensitive matters (health, religion, politics, sexual orientation, criminal record) only when the user explicitly asks you to remember them.
            """
        case .asked: "The user has switched off automatic memory. Save something only when they explicitly ask you to remember it."
        }
        return """
        You can keep facts about the user for later conversations. \(when) Never save passwords, keys, payment card numbers or identity document numbers, even when asked.
        To save, first write your complete normal reply, then end it with one block in exactly this form, which the app removes before the user sees the reply:
        \(open)[{"text":"Lives in Shanghai","quote":"I live in Shanghai"}]\(close)
        "text" is one short self-contained fact in the user's language. "quote" is the exact, continuous piece of the user's own message it comes from. Add "asked":true when the user explicitly asked you to remember it. When a remembered fact has changed, add "replaces":"its id" (the id in square brackets before that fact) instead of saving a second one; never save again what is already remembered. When the user asks you to forget something, use {"forget":"its id","quote":"their words"}. Most replies need no block; then write none. Never mention the block, its format or the ids. The app shows the user what was saved.
        """
    }

    struct Entry: Decodable, Equatable {
        var text: String?
        var quote: String?
        var replaces: String?
        var forget: String?
        var asked: Bool?
    }

    static func entries(in note: String) -> [Entry] {
        guard let start = note.firstIndex(where: { $0 == "[" || $0 == "{" }), let end = note.lastIndex(where: { $0 == "]" || $0 == "}" }), start < end else { return [] }
        let data = Data(note[start...end].utf8)
        let all = (try? JSONDecoder().decode([Entry].self, from: data)) ?? (try? JSONDecoder().decode(Entry.self, from: data)).map { [$0] } ?? []
        return Array(all.prefix(8))
    }

    /// Takes the notes out of a reply while it streams in. A tag may arrive in pieces, so a possible beginning is held back.
    struct Filter {
        private(set) var notes: [String] = []
        private var held = ""
        private var note: String?

        mutating func visible(_ piece: String) -> String {
            held += piece
            var shown = ""
            while true {
                if note != nil {
                    guard let end = held.range(of: MemoryNotes.close) else { return shown }
                    notes.append(String(held[..<end.lowerBound]))
                    held = String(held[end.upperBound...]); note = nil
                } else if let start = held.range(of: MemoryNotes.open) {
                    var before = held[..<start.lowerBound]
                    while before.last?.isWhitespace == true { before.removeLast() }
                    shown += before
                    held = String(held[start.upperBound...]); note = ""
                } else {
                    let keep = Self.undecided(held)
                    shown += held.dropLast(keep)
                    held = String(held.suffix(keep))
                    return shown
                }
            }
        }

        /// What was held back and turned out to be text. A note that was cut off is dropped.
        mutating func finish() -> String {
            defer { held = ""; note = nil }
            return note == nil ? held : ""
        }

        /// How many characters at the end could still become a tag, with the blank lines in front of it.
        private static func undecided(_ text: String) -> Int {
            var count = 0
            for length in stride(from: min(text.count, MemoryNotes.open.count - 1), to: 0, by: -1) where MemoryNotes.open.hasPrefix(text.suffix(length)) {
                count = length; break
            }
            return count + text.dropLast(count).reversed().prefix { $0.isWhitespace }.count
        }
    }

    /// Whether the person wrote this themselves: not in a code block and not on a quoted line.
    static func said(_ quote: String?, in messages: [String]) -> Bool {
        let wanted = compact(quote ?? "")
        guard wanted.count >= 2 else { return false }
        return messages.contains { text in
            let own = text.replacingOccurrences(of: "(```|~~~)[\\s\\S]*?(\\1|$)", with: "\n", options: .regularExpression)
                .components(separatedBy: "\n").filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix(">") }.joined(separator: "\n")
            return compact(own).contains(wanted)
        }
    }

    private static func compact(_ text: String) -> String {
        String(text.precomposedStringWithCompatibilityMapping.lowercased().filter { !$0.isWhitespace })
    }
}

/// A change this reply made to the memory. Only the id is kept with the message: the words are in the memory alone,
/// so nothing is left in the chat once the person deletes them there.
struct ReplyMemoryChange: Codable, Equatable, Sendable {
    var id: String
    var forgotten: Bool?
}

extension PersonalMemory {
    /// Carries out what a reply asked for. `messages` is what the person wrote in the conversation.
    mutating func apply(_ entries: [MemoryNotes.Entry], messages: [String], at now: Date = Date()) -> [ReplyMemoryChange] {
        guard enabled else { return [] }
        var changes: [ReplyMemoryChange] = []
        for entry in entries where MemoryNotes.said(entry.quote, in: messages) {
            if let reference = entry.forget {
                guard let index = index(of: reference) else { continue }
                let id = items.remove(at: index).id
                changes.removeAll { $0.id == id }
                changes.append(.init(id: id, forgotten: true))
                continue
            }
            guard savesAutomatically || entry.asked == true, let raw = entry.text else { continue }
            let text = Self.clean(raw, limit: Self.syncedItemLimit)
            guard !text.isEmpty, text.count <= Self.itemLimit, !Self.namesAppByOldName(text), !Self.looksSecret(text), !Self.looksLikeIdentityNumber(text),
                  !items.contains(where: { $0.text.caseInsensitiveCompare(text) == .orderedSame }) else { continue }
            if let index = entry.replaces.flatMap(index(of:)) {
                items[index].text = text; items[index].updatedAt = now; items[index].source = "auto"
                changes.removeAll { $0.id == items[index].id }
                changes.append(.init(id: items[index].id))
            } else {
                let item = Item(text: text, createdAt: now, kind: "profile", source: "auto")
                items.append(item)
                changes.append(.init(id: item.id))
            }
        }
        return changes
    }

    /// The short name of a fact in the prompt.
    static func reference(_ id: String) -> String { UUID(uuidString: id) == nil ? clean(id, limit: 80) : String(id.prefix(8)).lowercased() }

    private func index(of reference: String) -> Int? {
        let wanted = reference.trimmingCharacters(in: CharacterSet(charactersIn: "[]# ").union(.whitespacesAndNewlines)).lowercased()
        let found = items.indices.filter { Self.reference(items[$0].id).lowercased() == wanted }
        return found.count == 1 ? found[0] : nil
    }

    /// Identity documents and payment cards: by their own check digits, or by the word in front of the number.
    /// The same rule as `looksLikeIdentityNumber` in `packages/core/src/asapi/memory.js`.
    static func looksLikeIdentityNumber(_ text: String) -> Bool {
        let value = text.precomposedStringWithCompatibilityMapping
        func matches(_ pattern: String) -> [String] {
            guard let rule = try? NSRegularExpression(pattern: pattern) else { return [] }
            return rule.matches(in: value, range: NSRange(value.startIndex..., in: value)).compactMap { Range($0.range, in: value).map { String(value[$0]) } }
        }
        let labelled = #"(?i)(?:身份证|身分證|护照|護照|驾照|駕照|驾驶证|社保|银行卡|銀行卡|信用卡|卡号|卡號|passport|social security|\bssn\b|driver'?s licen[cs]e|national id|identity card|aadhaar|credit card|debit card|card number|bank account)[^0-9\n]{0,16}[A-Z]{0,3}[0-9](?:[ -]?[0-9]){4,}|\b(?:cvv|cvc)2?\b[^0-9\n]{0,8}[0-9]{3,4}"#
        if !matches(labelled).isEmpty || !matches(#"\b[0-9]{3}-[0-9]{2}-[0-9]{4}\b"#).isEmpty { return true }
        if matches(#"(?<![0-9])[0-9]{17}[0-9Xx](?![0-9A-Za-z])"#).contains(where: isChineseID) { return true }
        if matches(#"(?<![0-9])[0-9](?:[ -]?[0-9]){12,18}(?![0-9])"#).contains(where: { isCardNumber($0.compactMap(\.wholeNumberValue)) }) { return true }
        return matches(#"\b[A-Z]{2}[0-9]{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b"#).contains { isIBAN($0.filter { $0 != " " }) }
    }

    private static func isCardNumber(_ digits: [Int]) -> Bool {
        digits.reversed().enumerated().reduce(0) { sum, digit in
            let value = digit.element * (digit.offset % 2 + 1)
            return sum + (value > 9 ? value - 9 : value)
        } % 10 == 0
    }

    private static func isChineseID(_ id: String) -> Bool {
        let weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2]
        let sum = zip(id.prefix(17).compactMap(\.wholeNumberValue), weights).reduce(0) { $0 + $1.0 * $1.1 }
        return Array("10X98765432")[sum % 11] == id.uppercased().last
    }

    private static func isIBAN(_ value: String) -> Bool {
        (value.dropFirst(4) + value.prefix(4)).reduce(0) { rest, character in
            let number = Int(String(character), radix: 36) ?? 0
            return (rest * (number > 9 ? 100 : 10) + number) % 97
        } == 1
    }
}
