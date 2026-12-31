import Foundation

/// The system draws Chinese characters with the font of the first language of the phone. When Covey is not translated into
/// that language and shows Chinese, a phone in Japanese would mix Japanese shapes into it.
/// Compiled into the app and the share sheet, which run in processes of their own. The system draws the widgets right by itself.
enum ShownLanguage {
    /// Puts the language on screen before the others for this run. Call before any text is drawn: the system reads the order once.
    /// Nothing is saved.
    static func putFirst(_ identifier: String? = Bundle.main.preferredLocalizations.first) {
        func code(_ identifier: String) -> Locale.LanguageCode? { Locale.Language(identifier: identifier).languageCode }
        let preferred = Locale.preferredLanguages
        guard let identifier, let first = preferred.first, let shown = preferred.first(where: { code($0) == code(identifier) }),
              code(first) != code(shown) else { return }
        let defaults = UserDefaults.standard
        var arguments = defaults.volatileDomain(forName: UserDefaults.argumentDomain)
        arguments["AppleLanguages"] = [shown] + preferred.filter { $0 != shown }
        defaults.setVolatileDomain(arguments, forName: UserDefaults.argumentDomain)
    }
}
