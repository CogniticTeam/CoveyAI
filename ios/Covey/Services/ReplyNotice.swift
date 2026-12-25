import Foundation

/// What a finished reply says outside the app: which conversation it belongs to and how the answer opens.
/// Matches Covey for desktop.
enum ReplyNotice {
    static let titleWidth = 48
    static let bodyWidth = 160
    private static let enoughWidth = 40

    struct Notification: Equatable { let title: String; let body: String }

    /// The local notification for a reply that ended while Covey was in the background, or nil when none is due:
    /// the person stopped it or is looking at Covey.
    static func notification(outcome: GenerationOutcome, inBackground: Bool, title: String, text: String) -> Notification? {
        guard inBackground else { return nil }
        switch outcome {
        case .complete: return .init(title: self.title(title), body: opening(of: text) ?? L10n.text("回答已完成"))
        case .failed: return .init(title: self.title(title), body: L10n.text("回答未完成，请重试。"))
        case .stopped: return nil
        }
    }

    /// One notification per conversation: a newer reply replaces the older one.
    static func identifier(for conversation: UUID) -> String { "reply." + conversation.uuidString }

    /// The conversation title, cut to one line; "新对话" when it has none yet.
    static func title(_ value: String) -> String {
        let plain = truncate(inline(ShareSnapshot.mask(value)), width: titleWidth)
        return plain.isEmpty ? L10n.text("新对话") : plain
    }

    /// The first sentence or two of the answer as plain text, or nil when it has no words to show.
    static func opening(of text: String, width limit: Int = bodyWidth) -> String? {
        // Masked as a whole, before anything is cut, so no part of a key can be left over.
        let plain = plainText(ShareSnapshot.mask(String(text.prefix(6000))))
        var sentences: [String] = []
        plain.enumerateSubstrings(in: plain.startIndex..., options: .bySentences) { sentence, _, _, stop in
            if let sentence { sentences.append(sentence) }
            stop = sentences.count >= 12
        }
        while sentences.count > 1, isFiller(sentences[0]) { sentences.removeFirst() }
        var result = ""
        for (index, sentence) in sentences.enumerated() {
            if displayWidth(result) >= enoughWidth,
               index >= 2 || displayWidth(result + sentence.trimmingCharacters(in: .whitespaces)) > limit { break }
            result += sentence
            if displayWidth(result) > limit { break }
        }
        let opening = truncate(result, width: limit)
        return opening.isEmpty ? nil : opening
    }

    // MARK: Plain text

    /// Code blocks and images go away; headings are used only when there is no other text, tables only as a last resort.
    static func plainText(_ markdown: String) -> String {
        let source = markdown
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacing("(?is)<think>.*?(?:</think>|\\z)", "")
            .replacing("(?s)<!--.*?(?:-->|\\z)", "")
        var body: [(text: String, item: Bool)] = [], headings = body, rows = body
        var fence: String?
        for raw in source.components(separatedBy: "\n") {
            var line = raw.trimmingCharacters(in: .whitespaces)
            let mark = line.prefix { $0 == "`" || $0 == "~" }
            if let open = fence {
                if mark.hasPrefix(open), mark.count == line.count { fence = nil }
                continue
            }
            if mark.count >= 3, !line.dropFirst(mark.count).contains("`") { fence = String(mark); continue }
            line = line.replacing("^(?:>\\s?)+", "")
            if line.hasPrefix("|") {
                let cells = line.split(separator: "|").map { inline(String($0)) }
                    .filter { !$0.isEmpty && !$0.matches("^:?-+:?$") }
                if !cells.isEmpty, rows.count < 3 { rows.append((cells.joined(separator: " · "), true)) }
                continue
            }
            if line.isEmpty || line.matches("^(?:[-*_=]\\s*){3,}$") || line.matches("^\\[[^\\]]+\\]:\\s") { continue }
            if line.matches("^#{1,6}\\s") {
                let text = inline(line.replacing("^#{1,6}\\s+|\\s+#+$", ""))
                if !text.isEmpty { headings.append((text, false)) }
                continue
            }
            let content = line.replacing("^(?:[-*+•]|\\d{1,3}[.)])\\s+(?:\\[[ xX]\\]\\s+)?", "")
            let text = inline(content)
            if !text.isEmpty { body.append((text, content != line)) }
        }
        let lines = [body, headings, rows].first { !$0.isEmpty } ?? []
        return lines.reduce(into: "") { result, line in
            guard let last = result.last else { result = line.text; return }
            let wide = result.matches("[\\p{Han}\\p{Hiragana}\\p{Katakana}]")
            if "，。、；：！？…".contains(last) { result += line.text }
            else if last.isPunctuation, !")]\"'”’）」』%".contains(last) { result += " " + line.text }
            else { result += (line.item ? (wide ? "；" : "; ") : (wide ? "。" : ". ")) + line.text }
        }
    }

    private static func inline(_ value: String) -> String {
        value
            .replacing("!\\[[^\\]]*\\]\\([^)]*\\)", "")
            .replacing("\\[([^\\]]+)\\]\\((?:[^()]|\\([^)]*\\))*\\)", "$1")
            .replacing("\\[\\^[^\\]]+\\]", "")
            .replacing("<(https?://[^>\\s]+)>", "$1")
            .replacing("https?://([^\\s/?#)）\\]】，。；、]+)[^\\s)）\\]】，。；、]*", "$1")
            .replacing("(?i)</?(?:a|b|br|code|del|div|em|h[1-6]|i|img|kbd|li|mark|ol|p|s|span|strong|sub|sup|u|ul)(?:\\s[^>]*)?/?>", "")
            .replacing("`+([^`]*)`+", "$1")
            .replacing("(\\*\\*\\*|\\*\\*|~~)(?=\\S)(.+?)(?<=\\S)\\1", "$2")
            .replacing("(?<![\\w*])\\*(?=[^\\s*])([^*]+?)(?<=\\S)\\*(?![\\w*])", "$1")
            .replacing("(?<!\\w)(__|_)(?=\\S)(.+?)(?<=\\S)\\1(?!\\w)", "$2")
            // Control and direction characters can disguise text.
            .replacing("[\\p{Cc}\\x{200B}\\x{200E}\\x{200F}\\x{202A}-\\x{202E}\\x{2066}-\\x{2069}\\x{FEFF}]", " ")
            .replacing("\\s+", " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func isFiller(_ sentence: String) -> Bool {
        sentence.matches("(?i)^\\s*(?:好的|好|收到|明白了?|没问题|沒問題|sure(?: thing)?|okay|ok|certainly|of course|got it|absolutely)\\s*[!！。.，,~～]+\\s*$")
    }

    // MARK: Length

    /// Chinese characters and emoji count 2, Latin letters 1.
    static func displayWidth(_ text: String) -> Int { text.reduce(0) { $0 + width(of: $1) } }

    private static func width(of character: Character) -> Int {
        guard let scalar = character.unicodeScalars.first else { return 0 }
        if character.unicodeScalars.contains(where: { $0.properties.isEmojiPresentation || $0.value == 0xFE0F }) { return 2 }
        switch scalar.value {
        case 0x1100...0x115F, 0x2E80...0xA4CF, 0xAC00...0xD7A3, 0xF900...0xFAFF, 0xFE30...0xFE6F, 0xFF00...0xFF60, 0xFFE0...0xFFE6, 0x20000...0x3FFFF: return 2
        default: return 1
        }
    }

    /// Cuts between whole characters, for Latin text at the end of a word, and adds "…".
    static func truncate(_ text: String, width limit: Int) -> String {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard displayWidth(value) > limit else { return value }
        var used = 0
        var cut = String(value.prefix { character in
            used += width(of: character)
            return used <= limit - 1
        })
        let next = value.dropFirst(cut.count).first
        if let last = cut.last, let next, last.isASCII, last.isLetter || last.isNumber, next.isASCII, next.isLetter || next.isNumber,
           let space = cut.lastIndex(of: " "), cut.distance(from: cut.startIndex, to: space) * 10 > cut.count * 6 {
            cut = String(cut[..<space])
        }
        return cut.replacing("[\\s，。、；：，,.;:!?！？-]+$", "") + "…"
    }
}

private extension String {
    func replacing(_ pattern: String, _ template: String) -> String {
        replacingOccurrences(of: pattern, with: template, options: .regularExpression)
    }
    func matches(_ pattern: String) -> Bool { range(of: pattern, options: .regularExpression) != nil }
}
