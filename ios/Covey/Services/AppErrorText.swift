import AuthenticationServices
import CloudKit
import Foundation
import StoreKit

/// What an error alert says: the reason first, then what to do about it.
///
/// This is the only place that turns an error into words. Server answers are told apart by their stable
/// `code`, then by status. Their own text is never shown, except for the allowance, where the server
/// states when it returns.
struct AppErrorText: Equatable, Sendable {
    enum Context: Sendable {
        case general
        /// Sign-in, sign-up and password reset, where a 401 is about what was typed.
        case signIn
        /// A model service the person set up, where a 401 is about their API key and never about Covey.
        case customModel
    }

    let title: String
    var message: String? = nil
    var canRetry = false
    var offersPlans = false

    /// One line, for pages that show an error in place.
    var inline: String {
        guard let message else { return title }
        return L10n.text("\(title)。\(message)")
    }

    init(_ title: String, _ message: String? = nil, canRetry: Bool = false, offersPlans: Bool = false) {
        self.title = title; self.message = message; self.canRetry = canRetry; self.offersPlans = offersPlans
    }

    /// Splits a message written as whole sentences: the first is the title, the rest the explanation.
    init(sentences text: String) {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let end = text.range(of: "。") ?? text.range(of: ". ")
        let first = end.map { String(text[..<$0.lowerBound]) } ?? text
        let rest = end.map { text[$0.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines) } ?? ""
        self.init(first.hasSuffix(".") ? String(first.dropLast()) : first, rest.isEmpty ? nil : rest, canRetry: true)
    }

    init(_ error: Error, context: Context = .general) {
        self = Self.describe(error, context: context)
    }

    /// The person stopped it, so there is nothing to report.
    static func isCancellation(_ error: Error) -> Bool {
        if error is CancellationError || (error as? URLError)?.code == .cancelled { return true }
        if (error as? ASAuthorizationError)?.code == .canceled { return true }
        if case StoreKitError.userCancelled = error { return true }
        return (error as? CocoaError)?.code == .userCancelled
    }

    private static func describe(_ error: Error, context: Context) -> AppErrorText {
        switch error {
        case let error as AppErrorTextProviding: return error.errorText
        case let error as ChatError: return describe(error, context: context)
        case let error as ChatGPTAccountError: return AppErrorText(sentences: error.localizedDescription)
        case let error as URLError: return network(error.code, context: context)
        case let error as StoreKitError: return store(error)
        case let error as Product.PurchaseError:
            if case .purchaseNotAllowed = error { return purchasesOff }
            return AppErrorText(L10n.text("暂时无法购买此套餐"), L10n.text("请稍后重试，未完成的购买不会扣款。"), canRetry: true)
        case let error as ASAuthorizationError:
            // Code 1000 is what a device without a signed-in Apple Account reports.
            return error.code == .unknown
                ? AppErrorText(L10n.text("无法使用 Apple 登录"), L10n.text("请先在系统设置中登录 Apple 账户，再重试。"))
                : authorization("Apple")
        case let error as CKError: return cloud(error)
        case let error as CocoaError: return file(error)
        case is DecodingError: return unreadable(context)
        default: return unknown(reference: reference(for: error))
        }
    }

    private static func describe(_ error: ChatError, context: Context) -> AppErrorText {
        switch error {
        case .invalidURL: return AppErrorText(L10n.text("服务地址无效"), L10n.text("请输入有效的 HTTPS 服务地址。"))
        case .invalidResponse(let text): return text.isEmpty ? unreadable(context) : AppErrorText(sentences: text)
        case .malformedResponse: return unreadable(context)
        case .upstream:
            return context == .customModel
                ? AppErrorText(L10n.text("模型服务返回了错误"), L10n.text("请重试，或换一个模型。"), canRetry: true)
                : AppErrorText(L10n.text("模型没能完成回复"), L10n.text("请重试，或换一个模型。"), canRetry: true)
        case .fault(let status, let reference):
            if context == .customModel, let text = customModel(status) { return text }
            return AppErrorText(L10n.text("Covey 服务暂时出错"), withReference(L10n.text("请稍后重试。如果一直出现，请联系支持。"), reference), canRetry: true)
        case .interrupted: return AppErrorText(L10n.text("回复中断了"), L10n.text("已收到的内容会保留，可以重试。"), canRetry: true)
        case .noModel: return AppErrorText(L10n.text("当前模型无法使用"), L10n.text("请在模型菜单中重新选择。"))
        case .storage: return AppErrorText(L10n.text("无法读取或保存本机数据"), L10n.text("请检查设备存储空间后重试。"), canRetry: true)
        case .credentials: return AppErrorText(L10n.text("无法读取本机的登录凭据"), L10n.text("请解锁设备后重试。如果仍然失败，请重新登录。"), canRetry: true)
        case .http(let status, let code, let detail):
            let code = code?.lowercased() ?? ""
            if code.hasPrefix("model_pool_") { return allowance(code, detail: detail) }
            return known(code) ?? byStatus(status, context: context)
        }
    }

    /// Why a picture was not made. The codes are those of docs/image-generation/protocol-v1.md.
    init(image failure: ImageTaskFailure) {
        switch failure.code {
        case let code where code.hasPrefix("model_pool_"): self = Self.allowance(code, detail: failure.detail ?? "")
        case "content_blocked_prompt": self.init(L10n.text("描述未通过安全检查"), L10n.text("请修改图片描述后重试。"))
        case "content_blocked_input": self.init(L10n.text("参考图片未通过安全检查"), L10n.text("图片可能包含真人或受版权保护的内容，请换一张图片。"))
        case "content_blocked_output": self.init(L10n.text("生成的图片未通过安全检查"), L10n.text("请重试，或修改图片描述。"), canRetry: true)
        case "provider_busy", "image_service_unavailable": self.init(L10n.text("图片服务繁忙"), L10n.text("请稍后重试，或换一个图像模型。"), canRetry: true)
        case "provider_timeout", "queue_timeout": self.init(L10n.text("生成图片超时"), L10n.text("请重试。"), canRetry: true)
        case "interrupted": self.init(L10n.text("图片生成中断了"), L10n.text("请重试。"), canRetry: true)
        case "queue_full": self.init(L10n.text("正在生成的图片较多"), L10n.text("请等其中一张完成后再试。"), canRetry: true)
        case "image_service_disabled": self.init(L10n.text("图片生成暂未开放"), L10n.text("请稍后再试。"))
        case "prompt_too_long": self.init(L10n.text("图片描述太长"), L10n.text("请缩短描述后重试。"))
        case "upload_too_large": self.init(L10n.text("图片太大"), L10n.text("请选择较小的图片。"))
        case "upload_type_unsupported", "upload_invalid": self.init(L10n.text("无法使用这张图片"), L10n.text("请换一张 JPEG、PNG 或 WebP 图片。"))
        case "image_reference_missing", "image_reference_invalid", "not_found": self.init(L10n.text("找不到要使用的图片"), L10n.text("图片可能已被删除，请选择另一张。"))
        case "offline": self.init(L10n.text("没有网络连接"), L10n.text("请检查网络后重试。"), canRetry: true)
        default: self = Self.known(failure.code) ?? AppErrorText(L10n.text("图片没有生成"), L10n.text("请重试。如果一直出现，请联系支持。"), canRetry: true)
        }
    }

    // MARK: Server codes

    private static func allowance(_ code: String, detail: String) -> AppErrorText {
        if code == "model_pool_context" {
            return AppErrorText(L10n.text("对话内容太长"), L10n.text("请新建对话、换用更省额度的模型，或升级套餐。"), offersPlans: true)
        }
        return AppErrorText(L10n.text("额度不足"), detail.isEmpty ? L10n.text("请等额度恢复后再试，也可以升级套餐。") : detail, offersPlans: true)
    }

    private static func known(_ code: String) -> AppErrorText? {
        switch code {
        // Verification codes and accounts
        case "invalid_code": AppErrorText(L10n.text("验证码错误或已过期"), L10n.text("请核对最新一封邮件中的六位验证码，或重新获取。"))
        case "email_cooldown": AppErrorText(L10n.text("验证码发送过于频繁"), L10n.text("请等待约 1 分钟后重新获取。"))
        case "email_dispatch_busy": AppErrorText(L10n.text("验证码暂时无法发送"), L10n.text("当前请求较多，请过几分钟再试。"))
        case "email_unavailable": AppErrorText(L10n.text("验证码发送失败"), L10n.text("请稍后重新获取，或改用其他方式登录。"))
        case "auth_rate_limited", "too_many_attempts": AppErrorText(L10n.text("操作过于频繁"), L10n.text("请等待几分钟后再试。"))
        case "invalid_email": AppErrorText(L10n.text("邮箱格式不正确"), L10n.text("请检查邮箱地址后重试。"))
        case "email_not_supported": AppErrorText(L10n.text("无法使用此邮箱"), L10n.text("请换一个常用邮箱。"))
        // Does not say which part is taken.
        case "email_registered": AppErrorText(L10n.text("无法用这些信息注册"), L10n.text("请尝试直接登录，或重置密码。"))
        case "invalid_username": AppErrorText(L10n.text("用户名格式不正确"), L10n.text("用户名需为 2–32 位字母、数字、下划线或连字符。"))
        case "username_taken": AppErrorText(L10n.text("用户名已被使用"), L10n.text("请换一个用户名。"))
        case "invalid_password": AppErrorText(L10n.text("密码长度不符合要求"), L10n.text("密码需为 8 至 128 位。"))
        case "wrong_password", "password_required": AppErrorText(L10n.text("当前密码不正确"), L10n.text("请重新输入。"))
        case "invalid_avatar": AppErrorText(L10n.text("无法使用这张头像"), L10n.text("请换一张较小的 PNG、JPEG 或 WebP 图片。"))
        case "account_unavailable": AppErrorText(L10n.text("此账号目前不可用"), L10n.text("如有疑问，请联系支持。"))
        case "session_expired", "unauthorized", "auth_required", "tora_session", "proof_required", "invalid_proof", "session_bound":
            signedOut
        case "sign_in_required": AppErrorText(L10n.text("需要登录 Covey"), L10n.text("请登录后再试。"))
        case "registration_expired": AppErrorText(L10n.text("授权已过期"), L10n.text("请重新授权后再注册。"))
        case "identity_registered": AppErrorText(L10n.text("此账号已注册"), L10n.text("请返回后重新登录。"))

        // Other sign-in providers
        case "apple_authorization_invalid": authorization("Apple")
        case "google_authorization_invalid": authorization("Google")
        case "github_authorization_invalid", "github_callback_invalid": authorization("GitHub")
        case "qq_authorization_invalid": authorization("QQ")
        case "apple_unavailable": unavailable("Apple")
        case "google_unavailable": unavailable("Google")
        case "github_unavailable", "github_not_configured": unavailable("GitHub")
        case "qq_unavailable": unavailable("QQ")
        case "apple_email_required": AppErrorText(L10n.text("需要你的邮箱"), L10n.text("请允许 Apple 提供邮箱后重试。"))
        case "google_email_required": AppErrorText(L10n.text("邮箱尚未验证"), L10n.text("请使用已验证邮箱的 Google 账号。"))
        case "github_email_required": AppErrorText(L10n.text("邮箱尚未验证"), L10n.text("请先验证 GitHub 账号的邮箱。"))
        case "apple_link_required": AppErrorText(L10n.text("还不能用此 Apple 账号登录"), L10n.text("请先登录现有账号，再到账号管理中绑定 Apple。"))
        case "apple_already_linked": AppErrorText(L10n.text("无法绑定 Apple 账号"), L10n.text("此 Apple 账号或当前账号已有其他绑定。"))
        case "passkey_expired", "invalid_challenge": AppErrorText(L10n.text("通行密钥请求已过期"), L10n.text("请重试。"))
        case "passkey_limit": AppErrorText(L10n.text("通行密钥数量已达上限"), L10n.text("请先移除不再使用的通行密钥。"))
        case "passkey_failed", "invalid_origin", "passkey_not_found":
            AppErrorText(L10n.text("通行密钥验证失败"), L10n.text("请重试，或使用其他方式登录。"))
        case "passkey_unavailable": AppErrorText(L10n.text("通行密钥暂不可用"), L10n.text("请使用其他方式登录。"))

        // Deleting the account
        case "apple_revocation_unavailable": AppErrorText(L10n.text("暂时无法注销账号"), L10n.text("Apple 的注销服务暂不可用，请稍后重试。"))
        case "apple_deletion_proof_required", "apple_revocation_failed", "qq_deletion_proof_required":
            AppErrorText(L10n.text("无法确认账号身份"), L10n.text("请使用已关联的账号重新确认注销。"))
        case "contact_email_missing": AppErrorText(L10n.text("此账号没有绑定邮箱"), L10n.text("请使用已关联的账号确认注销。"))

        // Plans
        case "desktop_plan_active": AppErrorText(L10n.text("您已经在 Desktop 端订阅了套餐"), L10n.text("请在它到期后再从 App Store 订阅。"))

        // Chat
        case "concurrent_limit": AppErrorText(L10n.text("同时进行的回复已达上限"), L10n.text("请等其他回复完成后再试。"), canRetry: true)
        case "guest_busy", "service_paused", "try_again": busy
        case "guest_unavailable": AppErrorText(L10n.text("游客聊天暂不可用"), L10n.text("请稍后重试，或登录后继续。"), canRetry: true)
        case "rate_limited", "guest_rate_limited": tooFrequent
        case "subscription_required": AppErrorText(L10n.text("当前套餐不包含此模型"), L10n.text("升级套餐后即可使用，也可以改选其他模型。"), offersPlans: true)
        case "context_limit", "request_too_large": tooLong
        case "covey_allowance_exhausted": AppErrorText(L10n.text("额度不足"), L10n.text("请等额度恢复后再试，也可以升级套餐。"), offersPlans: true)
        case "thinking_limit": AppErrorText(L10n.text("今天的深度思考次数已用完"), L10n.text("关闭深度思考可以继续聊天，也可以升级套餐。"), offersPlans: true)
        case "content_filter": AppErrorText(L10n.text("内容未通过安全检查"), L10n.text("请调整内容后重试。"))
        case "moderation_unavailable": AppErrorText(L10n.text("安全检查暂不可用"), L10n.text("消息尚未发送给模型，请稍后重试。"), canRetry: true)
        case "model_retired": AppErrorText(L10n.text("此模型已下架"), L10n.text("请在模型菜单中重新选择。"))
        case "age_check_required": AppErrorText(L10n.text("验证年龄后才能继续使用"), L10n.text("账号已暂停使用。你仍可以查看和导出对话、管理订阅或注销账号。"))
        case "region_unavailable": AppErrorText(L10n.text("Covey 暂不向中国大陆提供服务"), L10n.text("你仍可以查看和导出本机对话、管理订阅、申请退款或注销账号。离开中国大陆后，Covey 会恢复正常使用。"))
        case "mobile_region_unavailable": AppErrorText(L10n.text("当前地区无法使用此模型"), L10n.text("请改选其他模型。"))
        case "mobile_attestation_unavailable", "invalid_app_attestation", "mobile_model_grant_required":
            AppErrorText(L10n.text("无法验证此 App"), L10n.text("请重试。如果仍然失败，请将 Covey 更新到最新版本。"), canRetry: true)
        case "deepseek_credentials": AppErrorText(L10n.text("模型服务暂时不可用"), L10n.text("请稍后重试，或换一个模型。"), canRetry: true)
        case "app_update_required", "qq_update_required":
            AppErrorText(L10n.text("需要更新 Covey"), L10n.text("请在 App Store 更新到最新版本后继续使用。"))
        case "blocked", "gateway_challenge":
            AppErrorText(L10n.text("请求被安全检查拦截"), L10n.text("请换一个网络或稍后重试。这不代表账号被停用。"), canRetry: true)

        // Attachments
        case "attachment_limit": AppErrorText(L10n.text("附件数量超出上限"), L10n.text("请减少附件，或升级套餐。"), offersPlans: true)
        case "file_too_large": AppErrorText(L10n.text("文件太大"), L10n.text("请选择较小的文件。"))

        // Shared links
        case "share_gone": AppErrorText(L10n.text("分享链接已失效"), L10n.text("请重新创建链接。"))
        case "too_large": AppErrorText(L10n.text("对话太长，无法分享"), L10n.text("请选择较短的一段对话。"))
        case "too_many": AppErrorText(L10n.text("分享链接数量已达上限"), L10n.text("请先在设置中撤销一些链接。"))

        // Desktop sign-in by QR code
        case "qr_expired": AppErrorText(L10n.text("二维码已过期"), L10n.text("请在电脑上刷新二维码后重新扫描。"))
        case "qr_used": AppErrorText(L10n.text("二维码已被使用"), L10n.text("请在电脑上刷新二维码后重新扫描。"))
        case "invalid_qr": AppErrorText(L10n.text("二维码无效"), L10n.text("请扫描 Covey 桌面版登录页上的二维码。"))
        case "provider_account_required": AppErrorText(L10n.text("登录方式不一致"), L10n.text("请先用桌面版所选的方式登录 Covey，再确认。"))

        // Subscriptions
        case "app_store_account_mismatch": AppErrorText(L10n.text("此订阅属于另一个 Covey 账号"), L10n.text("请登录购买时使用的 Covey 账号，再恢复购买。"))
        case "app_store_retry", "app_store_unavailable", "app_store_relay_unavailable": unsyncedPurchase
        case "app_store_environment_mismatch", "invalid_store_payload", "invalid_store_transaction", "invalid_store_signature",
             "invalid_store_notification", "unknown_store_product":
            AppErrorText(L10n.text("无法验证此订阅"), L10n.text("请稍后使用“恢复购买”重试，或联系支持。"), canRetry: true)
        default: nil
        }
    }

    private static func byStatus(_ status: Int, context: Context) -> AppErrorText {
        if context == .customModel, let text = customModel(status) { return text }
        switch (status, context) {
        case (401, .signIn): return AppErrorText(L10n.text("账号或密码不正确"), L10n.text("请检查后重试，或改用其他方式登录。"))
        case (400, .signIn), (422, .signIn): return AppErrorText(L10n.text("填写的信息未通过验证"), L10n.text("请检查后重试。"))
        case (403, .signIn): return AppErrorText(L10n.text("登录请求被拒绝"), L10n.text("请换一个网络或稍后重试。"))
        case (409, .signIn): return AppErrorText(L10n.text("无法用这些信息注册"), L10n.text("请尝试直接登录，或重置密码。"))
        // The password lock has no code of its own.
        case (429, .signIn): return AppErrorText(L10n.text("尝试次数过多"), L10n.text("请等待几分钟后再试。"))
        case (401, _): return signedOut
        case (403, _): return AppErrorText(L10n.text("当前账号没有使用权限"), L10n.text("请检查账号和套餐，或稍后重试。"))
        case (404, _), (410, _): return AppErrorText(L10n.text("内容不存在或已被删除"), L10n.text("请刷新后重试。"), canRetry: true)
        case (408, _), (504, _): return timedOut
        case (409, _): return AppErrorText(L10n.text("内容刚刚有变化"), L10n.text("请刷新后重试。"), canRetry: true)
        case (413, _): return tooLong
        case (429, _): return tooFrequent
        case (400, _), (422, _): return AppErrorText(L10n.text("服务没有接受这次请求"), L10n.text("请检查内容后重试。"), canRetry: true)
        case (500...599, _): return AppErrorText(L10n.text("Covey 服务暂时不可用"), L10n.text("请稍后重试。"), canRetry: true)
        default: return unknown(reference: "HTTP \(status)")
        }
    }

    private static func customModel(_ status: Int) -> AppErrorText? {
        switch status {
        case 400, 422: AppErrorText(L10n.text("模型服务没有接受这次请求"), L10n.text("请缩短内容后重试，或换一个模型。"), canRetry: true)
        case 401: AppErrorText(L10n.text("API Key 无效或已过期"), L10n.text("请换一个模型。"))
        case 402: AppErrorText(L10n.text("模型服务余额不足"), L10n.text("请到服务商处充值后重试。"), canRetry: true)
        case 403: AppErrorText(L10n.text("API Key 没有使用此模型的权限"), L10n.text("请到服务商处检查权限，或换一个模型。"))
        case 404: AppErrorText(L10n.text("找不到此模型或服务地址"), L10n.text("请换一个模型。"))
        case 429: AppErrorText(L10n.text("模型服务请求过于频繁或额度已用完"), L10n.text("请稍后重试，或到服务商处查看额度。"), canRetry: true)
        case 500...599: AppErrorText(L10n.text("模型服务暂时不可用"), L10n.text("请稍后重试，或换一个模型。"), canRetry: true)
        default: nil
        }
    }

    // MARK: Device and system errors

    private static func network(_ code: URLError.Code, context: Context) -> AppErrorText {
        switch code {
        case .notConnectedToInternet, .internationalRoamingOff, .callIsActive:
            return AppErrorText(L10n.text("没有网络连接"), L10n.text("请检查网络后重试。"), canRetry: true)
        case .dataNotAllowed:
            return AppErrorText(L10n.text("没有网络连接"), L10n.text("请连接 Wi-Fi，或在系统设置中允许 Covey 使用蜂窝数据。"), canRetry: true)
        case .networkConnectionLost: return AppErrorText(L10n.text("网络连接中断"), L10n.text("请检查网络后重试。"), canRetry: true)
        case .timedOut: return timedOut
        case .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate, .serverCertificateHasUnknownRoot,
             .serverCertificateNotYetValid, .appTransportSecurityRequiresSecureConnection:
            return context == .customModel
                ? AppErrorText(L10n.text("无法建立安全连接"), L10n.text("请检查服务的 HTTPS 证书和地址。"), canRetry: true)
                : AppErrorText(L10n.text("无法建立安全连接"), L10n.text("请检查设备的日期和时间，或换一个网络。"), canRetry: true)
        case .badServerResponse, .cannotParseResponse, .cannotDecodeContentData, .cannotDecodeRawData, .zeroByteResource, .dataLengthExceedsMaximum:
            return unreadable(context)
        default:
            return context == .customModel
                ? AppErrorText(L10n.text("无法连接到模型服务"), L10n.text("请检查服务地址和网络后重试。"), canRetry: true)
                : AppErrorText(L10n.text("无法连接到 Covey 服务"), L10n.text("请检查网络后重试。如果网络正常，请稍后再试。"), canRetry: true)
        }
    }

    private static func store(_ error: StoreKitError) -> AppErrorText {
        switch error {
        case .networkError: AppErrorText(L10n.text("无法连接到 App Store"), L10n.text("请检查网络后重试。"), canRetry: true)
        case .notAvailableInStorefront: AppErrorText(L10n.text("你所在的地区暂不提供此订阅"), L10n.text("可在 App Store 中检查账户的国家或地区。"))
        default: AppErrorText(L10n.text("App Store 暂时无法完成操作"), L10n.text("请稍后重试。"), canRetry: true)
        }
    }

    private static func cloud(_ error: CKError) -> AppErrorText {
        switch error.code {
        case .notAuthenticated, .accountTemporarilyUnavailable: AppErrorText(L10n.text("iCloud 尚未登录"), L10n.text("请先在系统设置中登录 iCloud。"))
        case .quotaExceeded: AppErrorText(L10n.text("iCloud 储存空间已满"), L10n.text("请清理 iCloud 空间后重试。"), canRetry: true)
        case .networkUnavailable, .networkFailure: AppErrorText(L10n.text("没有网络连接"), L10n.text("请检查网络后重试。"), canRetry: true)
        default: AppErrorText(L10n.text("iCloud 暂时无法同步"), L10n.text("请稍后重试。"), canRetry: true)
        }
    }

    private static func file(_ error: CocoaError) -> AppErrorText {
        switch error.code {
        case .fileWriteOutOfSpace: AppErrorText(L10n.text("设备存储空间不足"), L10n.text("请清理空间后重试。"), canRetry: true)
        case .fileNoSuchFile, .fileReadNoSuchFile: AppErrorText(L10n.text("找不到此文件"), L10n.text("文件可能已被移动或删除，请重新选择。"))
        case .fileReadNoPermission, .fileWriteNoPermission: AppErrorText(L10n.text("没有访问此文件的权限"), L10n.text("请换一个文件或位置。"))
        case .fileReadCorruptFile, .fileReadUnknown, .fileReadInapplicableStringEncoding, .fileReadUnknownStringEncoding, .fileReadTooLarge:
            AppErrorText(L10n.text("无法读取此文件"), L10n.text("请检查文件是否完好，或换一个文件。"))
        case .fileWriteUnknown, .fileWriteVolumeReadOnly, .fileWriteFileExists:
            AppErrorText(L10n.text("无法保存文件"), L10n.text("请检查设备存储空间后重试。"), canRetry: true)
        default: unknown(reference: reference(for: error))
        }
    }

    // MARK: Shared wording

    private static var signedOut: AppErrorText { AppErrorText(L10n.text("登录已过期"), L10n.text("请重新登录后继续。")) }
    private static var timedOut: AppErrorText { AppErrorText(L10n.text("请求超时"), L10n.text("网络较慢或服务繁忙，请稍后重试。"), canRetry: true) }
    private static var tooFrequent: AppErrorText { AppErrorText(L10n.text("请求过于频繁"), L10n.text("请稍等片刻再试。"), canRetry: true) }
    private static var tooLong: AppErrorText { AppErrorText(L10n.text("内容太长"), L10n.text("请缩短内容，或新建对话后重试。")) }
    private static var busy: AppErrorText { AppErrorText(L10n.text("服务暂时繁忙"), L10n.text("请稍后重试。"), canRetry: true) }
    static var purchasesOff: AppErrorText {
        AppErrorText(L10n.text("此设备不允许购买"), L10n.text("请在系统设置的“屏幕使用时间”中允许 App 内购买。"))
    }
    /// Apple has charged for the plan; only Covey does not know about it yet.
    static var unsyncedPurchase: AppErrorText {
        AppErrorText(L10n.text("订阅暂未同步"), L10n.text("购买记录仍然有效，请稍后使用“恢复购买”同步。"), canRetry: true)
    }
    private static func authorization(_ provider: String) -> AppErrorText {
        AppErrorText(L10n.text("\(provider) 授权未完成"), L10n.text("请重试，并在打开的页面中完成授权。"))
    }
    private static func unavailable(_ provider: String) -> AppErrorText {
        AppErrorText(L10n.text("\(provider) 登录暂不可用"), L10n.text("请稍后重试，或改用其他方式登录。"))
    }
    private static func unreadable(_ context: Context) -> AppErrorText {
        context == .customModel
            ? AppErrorText(L10n.text("无法识别模型服务的响应"), L10n.text("请检查服务地址和模型 ID。"), canRetry: true)
            : AppErrorText(L10n.text("服务返回的内容无法识别"), L10n.text("请稍后重试。如果仍然失败，请更新 Covey。"), canRetry: true)
    }
    private static func unknown(reference: String?) -> AppErrorText {
        AppErrorText(L10n.text("操作没有完成"), withReference(L10n.text("请重试。如果一直出现，请联系支持。"), reference), canRetry: true)
    }

    private static func withReference(_ message: String, _ reference: String?) -> String {
        guard let reference else { return message }
        return message + "\n" + L10n.text("错误编号：\(reference)")
    }

    /// Only Apple's own error domains; a Swift type name would mean nothing to the person reading it.
    private static func reference(for error: Error) -> String? {
        let error = error as NSError
        guard error.domain.hasPrefix("NS") || error.domain.hasPrefix("com.apple.") else { return nil }
        return "\(error.domain) \(error.code)"
    }
}

/// An error that knows its own wording, for types that live outside the core.
protocol AppErrorTextProviding: Error {
    var errorText: AppErrorText { get }
}
