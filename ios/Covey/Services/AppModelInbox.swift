import Foundation

extension AppModel {
    /// Reloads the unread count shown on Settings. Errors keep the last known count.
    func refreshUnreadMessages() async {
        guard canUseAccount else { unreadMessages = 0; return }
        let identity = identityGeneration
        guard let page = try? await accountDataService().messages() else { return }
        guard identity == identityGeneration else { return }
        unreadMessages = page.unread
    }

    /// The server's translation target for the current interface language.
    var inboxTranslationLanguage: String {
        switch L10n.language {
        case .simplifiedChinese: "zh"
        case .traditionalHongKong, .traditionalTaiwan: "zh-Hant"
        default: "en"
        }
    }
}
