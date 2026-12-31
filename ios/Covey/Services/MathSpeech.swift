import Foundation

/// Reads a formula in words, for VoiceOver and for reading an answer aloud.
enum MathSpeech {
    static func spoken(_ latex: String, locale: Locale = L10n.locale) -> String {
        let id = locale.identifier.lowercased()
        let words: Words = !id.hasPrefix("zh") ? .translated(L10n.language) ?? .english : id.contains("hant") || id.contains("hk") || id.contains("tw") ? .traditional : .simplified
        var reader = Reader(latex, words)
        return reader.list(until: nil).replacingOccurrences(of: " +", with: " ", options: .regularExpression)
            .replacingOccurrences(of: " ,", with: ",").trimmingCharacters(in: .whitespaces)
    }

    /// The words of one language. `%1` and `%2` are the parts of a construct.
    private struct Words {
        var fraction: String, root: String, nthRoot: String, squared: String, cubed: String, power: String, sub: String
        var from: String, to: String, over: String, vector: String, bar: String, hat: String, prime: String, binomial: String, row: String
        var signs: [String: String]

        static let english = Words(
            fraction: "%1 over %2", root: "square root of %1", nthRoot: "%1-th root of %2", squared: "squared", cubed: "cubed",
            power: "to the power of %1", sub: "sub %1", from: "from %1", to: "to %1", over: "above %1", vector: "vector %1", bar: "%1 bar",
            hat: "%1 hat", prime: "prime", binomial: "%1 choose %2", row: ",",
            signs: ["+": "plus", "-": "minus", "=": "equals", "<": "less than", ">": "greater than", "/": "over", "times": "times", "cdot": "times",
                    "div": "divided by", "pm": "plus or minus", "mp": "minus or plus", "leq": "less than or equal to", "geq": "greater than or equal to",
                    "neq": "not equal to", "approx": "approximately equal to", "equiv": "equivalent to", "infty": "infinity", "sum": "sum",
                    "prod": "product", "int": "integral", "iint": "double integral", "oint": "contour integral", "lim": "limit", "to": "to", "partial": "partial", "nabla": "nabla",
                    "in": "in", "notin": "not in", "subset": "subset of", "cup": "union", "cap": "intersection", "forall": "for all", "exists": "there exists",
                    "implies": "implies", "iff": "if and only if", "dots": "and so on", "degree": "degrees", "sim": "similar to", "propto": "proportional to",
                    "perp": "perpendicular to", "parallel": "parallel to", "angle": "angle", "emptyset": "empty set", "%": "percent"])
        static let simplified = Words(
            fraction: "%2 分之 %1", root: "根号 %1", nthRoot: "%2 的 %1 次方根", squared: "的平方", cubed: "的立方", power: "的 %1 次方", sub: "下标 %1",
            from: "从 %1", to: "到 %1", over: "上方 %1", vector: "向量 %1", bar: "%1 拔", hat: "%1 帽", prime: "撇", binomial: "%1 选 %2", row: "，",
            signs: ["+": "加", "-": "减", "=": "等于", "<": "小于", ">": "大于", "/": "除以", "times": "乘", "cdot": "乘", "div": "除以", "pm": "正负", "mp": "负正",
                    "leq": "小于等于", "geq": "大于等于", "neq": "不等于", "approx": "约等于", "equiv": "恒等于", "infty": "无穷", "sum": "求和", "prod": "连乘",
                    "int": "积分", "iint": "二重积分", "oint": "环路积分", "lim": "极限", "to": "趋于", "partial": "偏", "nabla": "梯度算子", "in": "属于", "notin": "不属于", "subset": "包含于",
                    "cup": "并", "cap": "交", "forall": "任意", "exists": "存在", "implies": "推出", "iff": "当且仅当", "dots": "等等", "degree": "度", "sim": "相似于",
                    "propto": "正比于", "perp": "垂直于", "parallel": "平行于", "angle": "角", "emptyset": "空集", "%": "百分号"])
        static let traditional = Words(
            fraction: "%2 分之 %1", root: "根號 %1", nthRoot: "%2 的 %1 次方根", squared: "的平方", cubed: "的立方", power: "的 %1 次方", sub: "下標 %1",
            from: "從 %1", to: "到 %1", over: "上方 %1", vector: "向量 %1", bar: "%1 拔", hat: "%1 帽", prime: "撇", binomial: "%1 選 %2", row: "，",
            signs: ["+": "加", "-": "減", "=": "等於", "<": "小於", ">": "大於", "/": "除以", "times": "乘", "cdot": "乘", "div": "除以", "pm": "正負", "mp": "負正",
                    "leq": "小於等於", "geq": "大於等於", "neq": "不等於", "approx": "約等於", "equiv": "恆等於", "infty": "無窮", "sum": "求和", "prod": "連乘",
                    "int": "積分", "iint": "二重積分", "oint": "環路積分", "lim": "極限", "to": "趨於", "partial": "偏", "nabla": "梯度算子", "in": "屬於", "notin": "不屬於", "subset": "包含於",
                    "cup": "聯集", "cap": "交集", "forall": "任意", "exists": "存在", "implies": "推出", "iff": "若且唯若", "dots": "等等", "degree": "度", "sim": "相似於",
                    "propto": "正比於", "perp": "垂直於", "parallel": "平行於", "angle": "角", "emptyset": "空集", "%": "百分號"])

        /// The words of the other languages are in `MathSpeech.strings`. Nil when a language has none, or not all of them.
        static func translated(_ language: AppLanguage) -> Words? {
            if language == .englishUS || language == .englishUK { return nil }
            var complete = true
            func word(_ key: String) -> String {
                let value = L10n.runtime(key, language: language, table: "MathSpeech")
                if value == key { complete = false }
                return value
            }
            guard word("fraction") != "fraction" else { return nil }
            let words = Words(
                fraction: word("fraction"), root: word("root"), nthRoot: word("nthRoot"), squared: word("squared"), cubed: word("cubed"),
                power: word("power"), sub: word("sub"), from: word("from"), to: word("to"), over: word("over"), vector: word("vector"),
                bar: word("bar"), hat: word("hat"), prime: word("prime"), binomial: word("binomial"), row: word("row"),
                signs: Dictionary(uniqueKeysWithValues: english.signs.keys.map { ($0, word("sign." + $0)) }))
            return complete ? words : nil
        }

        static func fill(_ form: String, _ first: String, _ second: String = "") -> String {
            form.replacingOccurrences(of: "%1", with: first).replacingOccurrences(of: "%2", with: second)
        }
    }

    private static let same = ["le": "leq", "leqslant": "leq", "ge": "geq", "geqslant": "geq", "ne": "neq", "rightarrow": "to", "longrightarrow": "to",
                               "Rightarrow": "implies", "Leftrightarrow": "iff", "ldots": "dots", "cdots": "dots", "vdots": "dots", "ddots": "dots",
                               "circ": "degree", "subseteq": "subset", "varnothing": "emptyset", "ast": "times", "limits": "", "nolimits": ""]
    /// Commands that only change how a formula looks. The ones with a value in braces of their own are in `measured`.
    private static let silent: Set<String> = ["left", "right", "middle", "big", "Big", "bigg", "Bigg", "bigl", "bigr", "Bigl", "Bigr", "biggl", "biggr", "Biggl", "Biggr",
        "quad", "qquad", "displaystyle", "textstyle", "scriptstyle", "limits", "nolimits", "hline", "nonumber", "notag", "boxed", "boldsymbol", "mathbb",
        "mathcal", "mathscr", "mathfrak", "mathsf", "bm", "underbrace", "overbrace", "mathop", "mathrel", "mathbin", "phantom"]
    private static let measured: Set<String> = ["begin", "end", "color", "textcolor", "hspace", "vspace", "label"]
    private static let texts: Set<String> = ["text", "textbf", "textit", "textrm", "mathrm", "mathbf", "mathit", "operatorname", "mbox", "ce", "pu", "tag"]
    private static let large: Set<String> = ["sum", "prod", "int", "iint", "oint", "lim", "max", "min", "sup", "inf"]

    private struct Reader {
        let text: [Character]
        let words: Words
        var at = 0, depth = 0

        init(_ latex: String, _ words: Words) { text = Array(latex); self.words = words }

        mutating func list(until end: Character?) -> String {
            var parts: [String] = [], operatorBefore = false
            depth += 1; defer { depth -= 1 }
            // Nothing a person writes nests this deep.
            if depth > 40 { at = text.count; return "" }
            while at < text.count {
                let character = text[at]
                if character == end { at += 1; break }
                switch character {
                case " ", "\n", "\t", "~", "&", "}": at += 1
                case "^", "_":
                    at += 1
                    let value = item()
                    if operatorBefore { parts.append(Words.fill(character == "^" ? words.to : words.from, value)) }
                    else if character == "_" { parts.append(Words.fill(words.sub, value)) }
                    else if value == words.signs["degree"] { parts.append(value) }
                    else if value == words.prime { parts.append(value) }
                    else { parts.append(value == "2" ? words.squared : value == "3" ? words.cubed : Words.fill(words.power, value)) }
                default:
                    let name = command
                    let value = item()
                    if name.map({ same[$0] ?? $0 }) != "" { operatorBefore = name.map { large.contains($0) } ?? false }
                    if !value.isEmpty { parts.append(value) }
                }
            }
            return parts.joined(separator: " ")
        }

        /// The name of the command that begins here.
        private var command: String? {
            guard at < text.count, text[at] == "\\" else { return nil }
            let name = String(text[(at + 1)...].prefix { $0.isASCII && $0.isLetter })
            return name.isEmpty ? nil : name
        }

        /// A group, a command with its values, a number or one sign.
        private mutating func item() -> String {
            while at < text.count, text[at] == " " { at += 1 }
            guard at < text.count else { return "" }
            let character = text[at]
            if character == "{" { at += 1; return list(until: "}") }
            if character.isNumber {
                var number = ""
                while at < text.count, text[at].isNumber || (text[at] == "." && at + 1 < text.count && text[at + 1].isNumber) { number.append(text[at]); at += 1 }
                return number
            }
            if character == "'" { at += 1; return words.prime }
            guard character == "\\" else { at += 1; return words.signs[String(character)] ?? String(character) }
            guard let name = command else {
                at += 2
                guard at - 1 < text.count else { return "" }
                switch text[at - 1] {
                case "\\": return words.row
                case ",", ";", ":", "!", " ", ">": return ""
                default: return words.signs[String(text[at - 1])] ?? String(text[at - 1])
                }
            }
            at += 1 + name.count
            if measured.contains(name) {
                let value = raw()
                if name == "begin", ["array", "alignedat", "alignat"].contains(value) { _ = raw() }
                return ""
            }
            if silent.contains(name) {
                if name == "left" || name == "right" || name == "middle", at < text.count, text[at] == "." { at += 1 }
                return ""
            }
            if texts.contains(name) { return raw() }
            switch name {
            case "frac", "dfrac", "tfrac", "cfrac": let top = item(); return Words.fill(words.fraction, top, item())
            case "binom", "dbinom", "tbinom": let top = item(); return Words.fill(words.binomial, top, item())
            case "sqrt":
                if at < text.count, text[at] == "[" { at += 1; let degree = list(until: "]"); return Words.fill(words.nthRoot, degree, item()) }
                return Words.fill(words.root, item())
            case "vec", "overrightarrow": return Words.fill(words.vector, item())
            case "bar", "overline": return Words.fill(words.bar, item())
            case "hat", "widehat": return Words.fill(words.hat, item())
            case "prime": return words.prime
            default:
                let name = same[name] ?? name
                return words.signs[name] ?? name
            }
        }

        /// The value in braces, letter by letter.
        private mutating func raw() -> String {
            while at < text.count, text[at] == " " { at += 1 }
            guard at < text.count, text[at] == "{" else { return "" }
            var open = 0, value = ""
            while at < text.count {
                let character = text[at]; at += 1
                if character == "{" { open += 1; if open == 1 { continue } }
                if character == "}" { open -= 1; if open == 0 { break } }
                value.append(character)
            }
            return value
        }
    }
}
