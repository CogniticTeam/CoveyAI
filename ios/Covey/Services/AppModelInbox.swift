import Foundation

extension AppModel {
    /// Reloads the unread count shown on Settings. Errors keep the last known count.
    func refreshUnreadMessages() async {
        guard canUseAccount else { unreadMessages = 0; return }
        let identity = identityGeneration
        guard let page = try? await accountDataService().messages() else { return }
        guard identity == identityGeneration else { return }
        unreadMessages = page.unread
        noteInboxLanguages(page)
    }

    /// The server's translation target for the current interface language.
    var inboxTranslationLanguage: String {
        let language = L10n.language
        switch language {
        case .simplifiedChinese: return "zh"
        case .traditionalHongKong, .traditionalTaiwan: return "zh-Hant"
        case .englishUK, .englishUS, .system: return "en"
        default: return inboxLanguages.contains(language.rawValue) ? language.rawValue : "en"
        }
    }

    func noteInboxLanguages(_ page: AccountMessagePage) {
        if let languages = page.translationLanguages { inboxLanguages = Set(languages) }
    }
}
