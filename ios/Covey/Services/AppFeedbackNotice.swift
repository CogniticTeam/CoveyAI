import Foundation

struct AppFeedbackNotice: Identifiable, Equatable, Sendable {
    let id = UUID()
    let message: String
    let createdAt = Date()

    func remainingDuration(voiceOver: Bool, now: Date = Date()) -> TimeInterval {
        max(0, createdAt.addingTimeInterval(voiceOver ? 6 : 3).timeIntervalSince(now))
    }
}

struct AppErrorNotice: Identifiable {
    let id = UUID()
    let title: String
    var message: String? = nil
    /// The cancel button's title; "关闭" when nil.
    var dismissTitle: String? = nil
    var isAccountSuspension = false
    let retry: (@MainActor () -> Void)?
    /// The second button's title; "重试" when nil.
    var retryTitle: String? = nil
    /// Runs when the cancel button is tapped.
    var onDismiss: (@MainActor () -> Void)? = nil

    /// The suspension alert is on screen again after its address was copied.
    var addressCopied = false

    static var appealEmail: String { RemoteContent.supportEmail }

    /// Shown once the server reports the account as banned. Cancel signs out and returns to sign-in.
    /// Names both ways to appeal, because some bans send no email: an account without an address, or one that was already banned.
    static func accountSuspension(addressCopied: Bool = false, onDismiss: (@MainActor () -> Void)?) -> AppErrorNotice {
        AppErrorNotice(
            title: L10n.text("您的账户已被暂停"),
            message: L10n.text("您的账户可能违反了《AI 模型使用准则》，我们已暂停您对 Covey 的访问权限。\n\n如需申诉，请打开我们发送至您注册邮箱的封禁通知邮件，点击其中的按钮提交申诉；也可以发邮件至 \(appealEmail)。"),
            dismissTitle: L10n.text("取消"),
            isAccountSuspension: true,
            retry: nil,
            onDismiss: onDismiss,
            addressCopied: addressCopied
        )
    }

    /// A mail draft to support that names the account, since it may be sent from another address.
    static func appealDraft(for account: AccountProfile?) -> URL? {
        var draft = URLComponents()
        draft.scheme = "mailto"
        draft.path = appealEmail
        var items = [URLQueryItem(name: "subject", value: L10n.text("Covey 账户申诉"))]
        if let account {
            let name = account.email.isEmpty ? account.username ?? "" : account.email
            items.append(URLQueryItem(name: "body", value: "\n\n" + L10n.text("账户：\(name)（ID \(String(account.id))）")))
        }
        draft.queryItems = items
        return draft.url
    }
}

extension AppErrorNotice {
    /// The second button opens the plans when a plan is the way on, and retries when the caller can.
    init(_ text: AppErrorText, retry: (@MainActor () -> Void)?, openPlans: @escaping @MainActor () -> Void) {
        self.init(title: text.title, message: text.message, retry: text.offersPlans ? openPlans : text.canRetry ? retry : nil,
                  retryTitle: text.offersPlans ? L10n.text("查看套餐") : nil)
    }
}
