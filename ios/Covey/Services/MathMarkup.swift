import Foundation

/// Finds formulas in Markdown: `\( \)` and `$ $` within a line of text, `\[ \]` and `$$ $$` also on lines of their own.
/// A dollar sign is only a formula when what it encloses can be one, so prices stay prices; code is never looked into.
enum MathMarkup {
    /// Stands for a formula while the text around it goes through the Markdown parser, which would eat its backslashes.
    static let placeholder: Character = "\u{E0F5}"
    /// Longer than this between two delimiters is not a formula but a delimiter that was never closed.
    private static let limit = 8000

    struct Formula: Hashable, Sendable {
        var latex: String
        /// As it was written, with its delimiters. Shown when it cannot be typeset, and copied.
        var source: String
        var display: Bool
    }

    static func mayContain(_ text: String) -> Bool {
        text.utf8.contains { $0 == dollar || $0 == backslash }
    }

    // MARK: Within a text

    /// The text with a placeholder for each formula, and the formulas in order.
    static func shield(_ text: String) -> (text: String, formulas: [Formula]) {
        guard mayContain(text), !text.contains(placeholder) else { return (text, []) }
        let bytes = Array(text.utf8), spans = scan(bytes).spans
        guard !spans.isEmpty else { return (text, []) }
        var result = "", formulas: [Formula] = [], end = 0
        for span in spans {
            result += string(bytes[end..<span.start]); result.append(placeholder)
            // `$$ $$` within a sentence is set like the text around it, as on Desktop.
            let alone = blank(bytes[..<span.start]) && blank(bytes[span.end...])
            formulas.append(Formula(latex: string(bytes[span.start + span.mark..<span.end - span.mark]), source: string(bytes[span.start..<span.end]),
                                    display: span.bracket || (span.double && alone)))
            end = span.end
        }
        return (result + string(bytes[end...]), formulas)
    }

    static func restore(_ text: String, _ formulas: [Formula], _ value: (Formula) -> String = \.source) -> String {
        guard !formulas.isEmpty else { return text }
        var result = "", next = formulas.makeIterator()
        for character in text {
            if character == placeholder, let formula = next.next() { result += value(formula) } else { result.append(character) }
        }
        return result
    }

    /// Styled Markdown in which each formula is replaced; the replacement keeps the style of the text around it.
    static func markdown(_ text: String, _ value: (Formula) -> AttributedString) -> AttributedString {
        func parse(_ text: String) -> AttributedString {
            (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
        }
        let shielded = shield(text)
        guard !shielded.formulas.isEmpty else { return parse(text) }
        let styled = parse(shielded.text)
        var result = AttributedString(), next = shielded.formulas.makeIterator()
        for run in styled.runs {
            var plain = ""
            func flush() {
                if !plain.isEmpty { result.append(AttributedString(plain, attributes: run.attributes)); plain = "" }
            }
            for character in styled.characters[run.range] {
                guard character == placeholder, let formula = next.next() else { plain.append(character); continue }
                flush()
                var piece = value(formula)
                piece.mergeAttributes(run.attributes, mergePolicy: .keepCurrent)
                result.append(piece)
            }
            flush()
        }
        return result
    }

    /// The text with its formulas in words, to be read aloud.
    static func speakable(_ text: String, locale: Locale) -> String {
        let shielded = shield(text)
        return restore(shielded.text, shielded.formulas) { " " + MathSpeech.spoken($0.latex, locale: locale) + " " }
    }

    // MARK: On lines of its own

    struct Block {
        /// The text before the formula on its line. When the formula cannot stand apart (in a list item that has nothing else,
        /// a quote or a heading), this is the whole line with the formula in it, and `formula` is nil.
        var line: String
        var formula: Formula?
        var after = ""
        /// How many of the following lines belong to it.
        var following = 0
    }

    static func block(in line: String, following: ArraySlice<String>) -> Block? {
        let bytes = Array(line.utf8), found = scan(bytes, .line)
        let before: ArraySlice<UInt8>, mark: String, bracket: Bool
        let trimmed = line.drop { $0 == " " || $0 == "\t" }
        let quote = trimmed.hasPrefix(">")
        if let span = found.spans.first(where: { $0.double || $0.bracket }), found.pending == nil || span.start < found.pending! {
            before = bytes[..<span.start]
            let apart = !quote && !bareMark(before) && !trimmed.hasPrefix("#")
            let after = string(bytes[span.end...]).trimmingCharacters(in: .whitespaces)
            guard apart, span.bracket || (blank(before) && after.allSatisfy(isPunctuation)) else { return nil }
            return finished(before: string(before), latex: string(bytes[span.start + 2..<span.end - 2]), source: string(bytes[span.start..<span.end]), after: after, following: 0)
        }
        guard let start = found.pending, start + 1 < bytes.count,
              bytes[start + 1] == (bytes[start] == dollar ? dollar : UInt8(ascii: "[")) else { return nil }
        before = bytes[..<start]; bracket = bytes[start] == backslash; mark = bracket ? "\\]" : "$$"
        var latex = [string(bytes[(start + 2)...])], length = latex[0].utf8.count
        for (offset, next) in following.enumerated() {
            var next = next[...]
            if isFence(next) { return nil }
            if quote { next = next.drop { $0 == " " }; if next.hasPrefix(">") { next = next.dropFirst() } }
            let rest = Array(next.utf8)
            guard let end = closer(rest, from: 0, bracket: bracket) else {
                length += rest.count
                if length > limit { return nil }
                latex.append(String(next)); continue
            }
            latex.append(string(rest[..<end]))
            let after = string(rest[(end + 2)...]).trimmingCharacters(in: .whitespaces)
            let opening = bracket ? "\\[" : "$$"
            guard latex.contains(where: { !$0.allSatisfy(\.isWhitespace) }) else { return nil }
            if quote || bareMark(before) || trimmed.hasPrefix("#") {
                return Block(line: string(before) + opening + latex.joined(separator: " ") + mark + after, following: offset + 1)
            }
            let joined = latex.joined(separator: "\n")
            return finished(before: string(before), latex: joined, source: opening + joined + mark, after: after, following: offset + 1)
        }
        return nil
    }

    private static func finished(before: String, latex: String, source: String, after: String, following: Int) -> Block {
        // A full stop or comma after the formula belongs to it; alone on the next line it would look lost.
        if !after.isEmpty, after.allSatisfy(isPunctuation) {
            let ascii = after.map { ["，": ",", "。": ".", "；": ";", "：": ":", "、": ","][$0] ?? String($0) }.joined()
            return Block(line: before, formula: Formula(latex: latex + "\\text{" + ascii + "}", source: source + after, display: true), following: following)
        }
        return Block(line: before, formula: Formula(latex: latex, source: source, display: true), after: after, following: following)
    }

    // MARK: While it is written

    /// Where a formula begins that is still being written at the end of the text. It is held back until it is complete,
    /// so its source never shows for a moment.
    static func pending(_ text: String) -> String.Index? {
        guard mayContain(text) else { return nil }
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        var fence: (mark: Character, count: Int)?, index = 0, paragraph = 0
        while index < lines.count {
            let line = lines[index]
            if let open = fence {
                let body = line.drop { $0 == " " || $0 == "\t" }, count = body.prefix { $0 == open.mark }.count
                if count >= open.count, body.dropFirst(count).allSatisfy(\.isWhitespace) { fence = nil }
                index += 1; paragraph = index; continue
            }
            if isFence(line) {
                let body = line.drop { $0 == " " || $0 == "\t" }
                fence = (body.first!, body.prefix { $0 == body.first! }.count); index += 1; paragraph = index; continue
            }
            if line.allSatisfy(\.isWhitespace) { index += 1; paragraph = index; continue }
            let bytes = Array(line.utf8)
            if !line.drop(while: { $0 == " " }).hasPrefix("|"), bytes.contains(where: { $0 == dollar || $0 == backslash }) {
                let found = scan(bytes, index == lines.count - 1 ? .open : .line)
                if let start = found.pending, start + 1 < bytes.count, bytes[start + 1] == dollar || bytes[start + 1] == UInt8(ascii: "[") {
                    let bracket = bytes[start] == backslash
                    var length = bytes.count - start, next = index + 1, closed = false
                    while next < lines.count, !isFence(lines[next]), length <= limit {
                        if closer(Array(lines[next].utf8), from: 0, bracket: bracket) != nil { closed = true; break }
                        length += lines[next].utf8.count + 1; next += 1
                    }
                    if closed { index = next + 1; paragraph = index; continue }
                    if next == lines.count, length <= limit { return text.utf8.index(line.startIndex, offsetBy: start) }
                }
            }
            index += 1
        }
        guard fence == nil, paragraph < lines.count, let last = lines.last, !last.drop(while: { $0 == " " }).hasPrefix("|") else { return nil }
        // `\( \)` may run over a line break, so the whole paragraph is read.
        let start = lines[paragraph].startIndex
        return scan(Array(text[start...].utf8), .open).pending.map { text.utf8.index(start, offsetBy: $0) }
    }

    // MARK: Reading

    private static let dollar = UInt8(ascii: "$"), backslash = UInt8(ascii: "\\"), tick = UInt8(ascii: "`"), newline = UInt8(ascii: "\n")

    private struct Span {
        var start: Int, end: Int
        /// Length of each delimiter.
        var mark: Int
        var double = false, bracket = false
    }

    private enum Extent {
        /// All there is: a delimiter that is not closed is text.
        case whole
        /// A line: `\\[` and `$$` may be closed on a later one.
        case line
        /// More of the text may follow, so whatever could become a formula is pending.
        case open
    }

    private static func scan(_ bytes: [UInt8], _ extent: Extent = .whole) -> (spans: [Span], pending: Int?) {
        let open = extent == .open
        var spans: [Span] = [], pending: Int?, i = 0
        let count = bytes.count
        while i < count {
            switch bytes[i] {
            case tick:
                var run = i; while run < count, bytes[run] == tick { run += 1 }
                let length = run - i
                var j = run, end: Int?
                while j < count {
                    guard bytes[j] == tick else { j += 1; continue }
                    var stop = j; while stop < count, bytes[stop] == tick { stop += 1 }
                    if stop - j == length { end = stop; break }
                    j = stop
                }
                // Code that is still being typed hides everything after it.
                if end == nil, open { return (spans, pending) }
                i = end ?? run
            case UInt8(ascii: "]") where i + 1 < count && bytes[i + 1] == UInt8(ascii: "("):
                // The address of a link.
                var j = i + 2
                while j < count, bytes[j] != UInt8(ascii: ")"), bytes[j] != UInt8(ascii: " "), bytes[j] != newline { j += 1 }
                i = j < count && bytes[j] == UInt8(ascii: ")") ? j : i + 1
            case backslash:
                guard i + 1 < count else { if open { pending = pending ?? i }; i += 1; continue }
                let next = bytes[i + 1]
                guard next == UInt8(ascii: "(") || next == UInt8(ascii: "[") else { i += 2; continue }
                let bracket = next == UInt8(ascii: "[")
                if let end = closer(bytes, from: i + 2, bracket: bracket, round: !bracket), end - i < limit {
                    if canBeFormula(bytes[(i + 2)..<end], escapedBracket: bracket) { spans.append(Span(start: i, end: end + 2, mark: 2, bracket: bracket)) }
                    i = end + 2
                } else {
                    if open || (bracket && extent == .line), count - i < limit { return (spans, pending ?? i) }
                    i += 2
                }
            case dollar where i + 1 < count && bytes[i + 1] == dollar:
                if let end = closer(bytes, from: i + 2, bracket: false), end - i < limit {
                    if !blank(bytes[(i + 2)..<end]) { spans.append(Span(start: i, end: end + 2, mark: 2, double: true)) }
                    i = end + 2
                } else {
                    if extent != .whole, count - i < limit { return (spans, pending ?? i) }
                    i += 2
                }
            case dollar:
                guard i + 1 < count else { if open { pending = pending ?? i }; i += 1; continue }
                let attached = i > 0 && isWord(bytes[i - 1])
                var j = i + 1
                while j < count, bytes[j] != dollar, bytes[j] != newline { j += bytes[j] == backslash ? 2 : 1 }
                j = min(j, count)
                let inner = bytes[(i + 1)..<j]
                guard !attached, let first = inner.first, !isSpace(first) else { i += 1; continue }
                if j < count, bytes[j] == dollar {
                    let double = j + 1 < count && bytes[j + 1] == dollar
                    if !double, !isSpace(inner.last!), !(j + 1 < count && isWord(bytes[j + 1])), readsAsFormula(string(inner)) {
                        // The next character decides whether this one closes: "$5/$10".
                        if open, j + 1 == count { return (spans, pending ?? i) }
                        spans.append(Span(start: i, end: j + 1, mark: 1)); i = j + 1
                    } else { i += 1 }
                } else {
                    if open, j == count, inner.count < 240, readsAsFormula(string(inner)) { return (spans, pending ?? i) }
                    i += 1
                }
            default: i += 1
            }
        }
        return (spans, pending)
    }

    private static func closer(_ bytes: [UInt8], from start: Int, bracket: Bool, round: Bool = false) -> Int? {
        var i = start
        while i + 1 < bytes.count {
            if bytes[i] == backslash {
                if bracket || round, bytes[i + 1] == UInt8(ascii: round ? ")" : "]") { return i }
                i += 2
            } else if !bracket, !round, bytes[i] == dollar, bytes[i + 1] == dollar { return i } else { i += 1 }
        }
        return nil
    }

    /// `\[1\]` and `\[注\]` are brackets that were escaped, not formulas.
    private static func canBeFormula(_ bytes: ArraySlice<UInt8>, escapedBracket: Bool) -> Bool {
        if blank(bytes) { return false }
        if !escapedBracket { return true }
        return bytes.contains { !isSpace($0) && !(48...57).contains($0) && $0 < 128 && $0 != UInt8(ascii: ",") && $0 != UInt8(ascii: "-") }
    }

    /// Whether what follows a single dollar sign can be a formula and not a price or a sentence between two prices.
    private static func readsAsFormula(_ text: String) -> Bool {
        let words: Set<String> = ["text", "textbf", "textit", "textrm", "mathrm", "mathbf", "mathit", "operatorname", "mbox", "ce", "pu"]
        let scalars = Array(text.unicodeScalars)
        var i = 0, prose = 0, spaced = true
        func letter(_ s: Unicode.Scalar) -> Bool { s.isASCII && s.properties.isAlphabetic }
        while i < scalars.count {
            let scalar = scalars[i]
            if scalar == "\\" {
                var end = i + 1; while end < scalars.count, letter(scalars[end]) { end += 1 }
                let name = String(String.UnicodeScalarView(scalars[(i + 1)..<end]))
                i = max(end, i + 2); spaced = false
                if words.contains(name), i < scalars.count, scalars[i] == "{" {
                    var depth = 0
                    while i < scalars.count { if scalars[i] == "{" { depth += 1 } else if scalars[i] == "}" { depth -= 1 }; i += 1; if depth == 0 { break } }
                }
                continue
            }
            // Chinese, Japanese, Korean and full-width signs.
            if (0x2E80...0x9FFF).contains(scalar.value) || (0xAC00...0xD7A3).contains(scalar.value) || (0xF900...0xFAFF).contains(scalar.value)
                || (0xFF00...0xFFEF).contains(scalar.value) || scalar.value >= 0x20000 { return false }
            if letter(scalar) {
                var end = i; while end < scalars.count, letter(scalars[end]) { end += 1 }
                if spaced, end - i >= 2 { prose += 1 }
                i = end; spaced = false; continue
            }
            spaced = scalar == " "; i += 1
        }
        return prose < (scalars.first.map { ("0"..."9").contains($0) } == true ? 1 : 3)
    }

    private static func bareMark(_ bytes: ArraySlice<UInt8>) -> Bool {
        let text = string(bytes).trimmingCharacters(in: .whitespaces)
        if ["-", "*", "+"].contains(text) || (!text.isEmpty && text.allSatisfy { $0 == "#" }) { return true }
        let digits = text.prefix { $0.isNumber }.count
        return digits > 0 && [".", ")"].contains(String(text.dropFirst(digits)))
    }

    private static func isFence(_ line: Substring) -> Bool {
        let line = line.drop { $0 == " " || $0 == "\t" }
        return line.hasPrefix("```") || line.hasPrefix("~~~")
    }
    private static func isPunctuation(_ character: Character) -> Bool { ",.;:!?，。；：、！？".contains(character) }
    private static func isSpace(_ byte: UInt8) -> Bool { byte == 32 || byte == 9 || byte == 10 || byte == 13 }
    private static func isWord(_ byte: UInt8) -> Bool { (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte) }
    private static func blank(_ bytes: ArraySlice<UInt8>) -> Bool { bytes.allSatisfy(isSpace) }
    private static func string(_ bytes: ArraySlice<UInt8>) -> String { String(decoding: bytes, as: UTF8.self) }
}
