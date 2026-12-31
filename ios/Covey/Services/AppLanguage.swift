import Foundation

enum AppLanguage: String, CaseIterable, Identifiable, Sendable {
    case system
    case englishUK = "en-GB", englishUS = "en-US", simplifiedChinese = "zh"
    case traditionalHongKong = "zh-HK", traditionalTaiwan = "zh-TW"
    // Raw values are the names of the .lproj folders.
    case arabic = "ar", french = "fr", russian = "ru", spanish = "es"

    var id: String { rawValue }
    var nativeName: String {
        switch self {
        case .system: L10n.text("跟随系统")
        case .englishUK: "English (UK)"
        case .englishUS: "English (US)"
        case .simplifiedChinese: "简体中文"
        case .traditionalHongKong: "繁體中文（中國香港）"
        case .traditionalTaiwan: "繁體中文（中國台灣）"
        case .arabic: "العربية"
        case .french: "Français"
        case .spanish: "Español"
        case .russian: "Русский"
        }
    }
    var resourceCode: String {
        switch self {
        case .system: resolved().resourceCode
        case .englishUS: "en"
        case .simplifiedChinese: "zh-Hans"
        case .traditionalTaiwan: "zh-Hant"
        default: rawValue
        }
    }
    var localeIdentifier: String {
        switch self {
        case .system: resolved().localeIdentifier
        case .simplifiedChinese: "zh-Hans-CN"
        default: rawValue
        }
    }
    /// How dates and numbers are written. The translations use the digits 0 to 9, so numbers do too.
    var locale: Locale {
        let language = resolved()
        return Locale(identifier: language == .arabic ? "ar@numbers=latn" : language.localeIdentifier)
    }
    var isRTL: Bool { Locale.Language(identifier: resolved().localeIdentifier).characterDirection == .rightToLeft }
    func resolved(preferred: [String] = Locale.preferredLanguages) -> AppLanguage {
        guard self == .system else { return self }
        for language in preferred {
            let code = language.replacingOccurrences(of: "_", with: "-").lowercased()
            if ["zh-hk", "zh-mo", "zh-hant-hk", "zh-hant-mo"].contains(where: { code == $0 || code.hasPrefix($0 + "-") }) { return .traditionalHongKong }
            if code.hasPrefix("zh-hant") || code.hasPrefix("zh-tw") { return .traditionalTaiwan }
            if code == "zh" || code.hasPrefix("zh-") { return .simplifiedChinese }
            if code.hasPrefix("en-gb") || code.hasPrefix("en-uk") { return .englishUK }
            if code == "en" || code.hasPrefix("en-") { return .englishUS }
            // The region does not matter for the others: es-ES and es-MX share one translation.
            if let match = AppLanguage(rawValue: String(code.prefix { $0 != "-" })), match != .system { return match }
        }
        return .englishUS
    }

    /// Which of the extra forms a counted number needs, after the plural rules of Unicode CLDR for whole numbers.
    /// Nil means the plain text, which is also the right one where a language has a single form after numbers.
    enum PluralForm: String, Sendable { case one, few }
    func pluralForm(_ number: Int) -> PluralForm? {
        let number = abs(number)
        switch self {
        case .russian:
            let last = number % 10, lastTwo = number % 100
            if last == 1, lastTwo != 11 { return .one }
            return (2...4).contains(last) && !(12...14).contains(lastTwo) ? .few : nil
        case .arabic: return (3...10).contains(number % 100) ? .few : nil
        case .french: return number <= 1 ? .one : nil
        case .englishUK, .englishUS, .spanish: return number == 1 ? .one : nil
        default: return nil
        }
    }
}
