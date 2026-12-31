import Foundation

struct LocalizedPhrase: ExpressibleByStringLiteral, ExpressibleByStringInterpolation {
    let key: String
    let arguments: [Argument]
    enum Argument {
        case text(String), integer(Int)
        func formatted(locale: Locale) -> String {
            switch self {
            case .text(let value): return value
            case .integer(let value):
                let formatter = NumberFormatter()
                formatter.locale = locale; formatter.numberStyle = .decimal
                formatter.usesGroupingSeparator = false; formatter.maximumFractionDigits = 0
                return formatter.string(from: NSNumber(value: value)) ?? String(value)
            }
        }
    }
    init(stringLiteral value: String) { key = value; arguments = [] }
    init(stringInterpolation: StringInterpolation) { key = stringInterpolation.key; arguments = stringInterpolation.arguments }
    struct StringInterpolation: StringInterpolationProtocol {
        var key = ""
        var arguments: [Argument] = []
        init(literalCapacity: Int, interpolationCount: Int) { key.reserveCapacity(literalCapacity); arguments.reserveCapacity(interpolationCount) }
        mutating func appendLiteral(_ value: String) { key += value.replacingOccurrences(of: "%", with: "%%") }
        mutating func appendInterpolation(_ value: Int) { append(.integer(value)) }
        mutating func appendInterpolation<T>(_ value: T) { append(.text(String(describing: value))) }
        private mutating func append(_ argument: Argument) { arguments.append(argument); key += "%\(arguments.count)$@" }
    }
}

enum L10n {
    private final class State: @unchecked Sendable {
        let lock = NSLock()
        var language = AppLanguage.system
        var bundles: [String: Bundle] = [:]
        /// The app's own words, looked up again for every row that is drawn. There are as many as there are phrases in the code.
        var phrases: [AppLanguage: [String: String]] = [:]
        var locales: [AppLanguage: Locale] = [:]
        /// Wording the service changed, in one language (see `RemoteContent`).
        var replaced: (code: String, texts: [String: String]) = ("", [:])
        /// The language that following the system means now.
        var system: AppLanguage?

        init() {
            NotificationCenter.default.addObserver(forName: NSLocale.currentLocaleDidChangeNotification, object: nil, queue: nil) { [weak self] _ in
                guard let self else { return }
                self.lock.withLock { self.system = nil }
            }
        }
    }
    private static let state = State()
    private static let formatTokens = try! NSRegularExpression(pattern: "%([1-9][0-9]*)\\$@|%%")
    static var language: AppLanguage {
        state.lock.withLock {
            guard state.language == .system else { return state.language }
            if let system = state.system { return system }
            let system = AppLanguage.system.resolved()
            state.system = system
            return system
        }
    }
    static var locale: Locale {
        let language = self.language
        return state.lock.withLock {
            if let ready = state.locales[language] { return ready }
            let locale = language.locale
            state.locales[language] = locale
            return locale
        }
    }
    static var isRTL: Bool { language.isRTL }
    static func use(_ language: AppLanguage) { state.lock.withLock { state.language = language; state.system = nil } }

    static func replace(_ texts: [String: String], for code: String) { state.lock.withLock { state.replaced = (code, texts) } }

    static func text(_ phrase: LocalizedPhrase) -> String {
        let language = self.language
        let translated: String
        let changed = state.lock.withLock { state.replaced.texts[phrase.key].map { ($0, state.replaced.code) } }
        let replacement = changed.flatMap { $0.1 == RemoteContent.code(for: language) ? $0.0 : nil }
        if let replacement { translated = replacement }
        else if let ready = state.lock.withLock({ state.phrases[language]?[phrase.key] }) { translated = ready }
        else {
            translated = runtime(phrase.key, language: language)
            state.lock.withLock { state.phrases[language, default: [:]][phrase.key] = translated }
        }
        guard !phrase.arguments.isEmpty else { return translated }
        let locale = self.locale
        let counted = replacement ?? counted(phrase, language: language) ?? translated
        let format = validFormat(counted, arguments: phrase.arguments.count) ? counted : phrase.key
        let range = NSRange(format.startIndex..<format.endIndex, in: format)
        var result = ""
        var cursor = format.startIndex
        for match in formatTokens.matches(in: format, range: range) {
            guard let token = Range(match.range, in: format) else { continue }
            result += format[cursor..<token.lowerBound]
            if let capture = Range(match.range(at: 1), in: format), let index = Int(format[capture]) {
                let value = phrase.arguments[index - 1].formatted(locale: locale)
                result += language.isRTL ? "\u{2068}" + value + "\u{2069}" : value
            } else { result += "%" }
            cursor = token.upperBound
        }
        result += format[cursor...]
        return result
    }
    /// The wording for this number where a language needs another one, kept next to the plain text as `key#one` and `key#few`.
    private static func counted(_ phrase: LocalizedPhrase, language: AppLanguage) -> String? {
        let number = phrase.arguments.lazy.compactMap { if case .integer(let value) = $0 { value } else { nil } }.first
        guard let number, let form = language.pluralForm(number) else { return nil }
        let key = phrase.key + "#" + form.rawValue
        if let ready = state.lock.withLock({ state.phrases[language]?[key] }) { return ready.isEmpty ? nil : ready }
        let found = translation(key, code: language.resourceCode, bundle: .main, table: "Localizable") ?? ""
        state.lock.withLock { state.phrases[language, default: [:]][key] = found }
        return found.isEmpty ? nil : found
    }
    static func validFormat(_ format: String, arguments: Int) -> Bool {
        let range = NSRange(format.startIndex..<format.endIndex, in: format)
        let matches = formatTokens.matches(in: format, range: range)
        let remaining = formatTokens.stringByReplacingMatches(in: format, range: range, withTemplate: "")
        guard !remaining.contains("%") else { return false }
        let indexes = matches.compactMap { match -> Int? in
            guard let capture = Range(match.range(at: 1), in: format) else { return nil }
            return Int(format[capture])
        }.sorted()
        guard arguments >= 0 else { return false }
        return indexes == (arguments == 0 ? [] : Array(1...arguments))
    }
    static func runtime(_ key: String, language: AppLanguage? = nil, bundle: Bundle = .main, table: String = "Localizable") -> String {
        let selected = (language ?? self.language).resolved()
        for code in [selected.resourceCode, "en"] {
            if let value = translation(key, code: code, bundle: bundle, table: table) { return value }
        }
        return key
    }
    /// One language's own text for a key, or nil when it has none.
    private static func translation(_ key: String, code: String, bundle: Bundle, table: String) -> String? {
        let missing = "\u{e000}missing-localization\u{e000}"
        let cacheKey = bundle.bundlePath + "|" + code
        let cached = state.lock.withLock { state.bundles[cacheKey] }
        let localized: Bundle
        if let cached { localized = cached }
        else if let path = bundle.path(forResource: code, ofType: "lproj"), let loaded = Bundle(path: path) {
            state.lock.withLock { state.bundles[cacheKey] = loaded }
            localized = loaded
        } else { return nil }
        let value = localized.localizedString(forKey: key, value: missing, table: table)
        return value == missing ? nil : value
    }
}
