import AuthenticationServices
import CloudKit
import Foundation
import StoreKit
import XCTest
@testable import CoveyChatCore

final class AppErrorTextTests: XCTestCase {
    private let vague = L10n.text("操作没有完成")

    /// Every code the live server or the app itself sends to iOS. A new one belongs here and in AppErrorText.
    private let codes = [
        "invalid_code", "email_cooldown", "email_dispatch_busy", "email_unavailable", "auth_rate_limited", "too_many_attempts",
        "invalid_email", "email_not_supported", "email_registered", "invalid_username", "username_taken", "invalid_password",
        "wrong_password", "password_required", "invalid_avatar", "account_unavailable", "session_expired", "unauthorized",
        "auth_required", "tora_session", "proof_required", "invalid_proof", "session_bound", "sign_in_required",
        "registration_expired", "identity_registered",
        "apple_authorization_invalid", "google_authorization_invalid", "github_authorization_invalid", "github_callback_invalid",
        "qq_authorization_invalid", "apple_unavailable", "google_unavailable", "github_unavailable", "github_not_configured",
        "qq_unavailable", "apple_email_required", "google_email_required", "github_email_required", "apple_link_required",
        "apple_already_linked", "passkey_failed", "invalid_challenge", "passkey_expired", "passkey_limit", "invalid_origin", "passkey_not_found",
        "passkey_unavailable", "apple_revocation_unavailable", "apple_deletion_proof_required", "apple_revocation_failed",
        "qq_deletion_proof_required", "contact_email_missing",
        "concurrent_limit", "guest_busy", "service_paused", "try_again", "guest_unavailable", "rate_limited", "guest_rate_limited",
        "subscription_required", "context_limit", "request_too_large", "covey_allowance_exhausted", "thinking_limit",
        "content_filter", "moderation_unavailable", "model_retired", "region_unavailable", "age_check_required", "mobile_region_unavailable", "mobile_attestation_unavailable",
        "invalid_app_attestation", "mobile_model_grant_required", "deepseek_credentials", "app_update_required",
        "qq_update_required", "blocked", "gateway_challenge", "attachment_limit", "file_too_large",
        "share_gone", "too_large", "too_many",
        "qr_expired", "qr_used", "invalid_qr", "provider_account_required",
        "app_store_account_mismatch", "app_store_retry", "app_store_unavailable", "app_store_relay_unavailable",
        "app_store_environment_mismatch", "invalid_store_payload", "invalid_store_transaction", "invalid_store_signature",
        "invalid_store_notification", "unknown_store_product", "model_pool_exhausted", "model_pool_context",
    ]

    func testEveryKnownCodeSaysWhatHappenedAndWhatToDoWithoutTheServerText() {
        for code in codes {
            for context in [AppErrorText.Context.general, .signIn, .customModel] {
                // 418 has no wording of its own, so a code that is not handled falls through to the vague text.
                let detail = code == "model_pool_exhausted" ? "" : "private-detail Credits https://internal.invalid"
                let text = AppErrorText(ChatError.http(418, code.uppercased(), detail), context: context)
                XCTAssertNotEqual(text.title, vague, code)
                XCTAssertFalse(text.message?.isEmpty ?? true, code)
                XCTAssertFalse(text.inline.contains("private-detail"), code)
            }
        }
    }

    func testAWrongVerificationCodeSaysSo() {
        let text = AppErrorText(ChatError.http(400, "invalid_code", "验证码错误或已过期"), context: .signIn)
        XCTAssertEqual(text.title, L10n.text("验证码错误或已过期"))
        XCTAssertEqual(text.message, L10n.text("请核对最新一封邮件中的六位验证码，或重新获取。"))
    }

    func testSignUpDoesNotSayThatAnEmailIsRegistered() {
        for error in [ChatError.http(409, "email_registered", "该邮箱已注册，请直接登录"), .http(409, nil, "")] {
            let text = AppErrorText(error, context: .signIn)
            XCTAssertEqual(text.title, L10n.text("无法用这些信息注册"))
            XCTAssertFalse(text.inline.contains("已注册"))
        }
    }

    func testStatusesWithoutACodeReadByWhereTheyHappened() {
        XCTAssertEqual(AppErrorText(ChatError.http(401, nil, ""), context: .signIn).title, L10n.text("账号或密码不正确"))
        XCTAssertEqual(AppErrorText(ChatError.http(401, nil, "")).title, L10n.text("登录已过期"))
        XCTAssertEqual(AppErrorText(ChatError.http(401, nil, ""), context: .customModel).title, L10n.text("API Key 无效或已过期"))
        XCTAssertEqual(AppErrorText(ChatError.http(429, nil, ""), context: .signIn).title, L10n.text("尝试次数过多"))
        for context in [AppErrorText.Context.general, .signIn, .customModel] {
            for status in [400, 401, 403, 404, 408, 409, 410, 413, 422, 429, 500, 502, 503, 504, 599] {
                let text = AppErrorText(ChatError.http(status, nil, "private-detail"), context: context)
                XCTAssertNotEqual(text.title, vague, "\(status)")
                XCTAssertFalse(text.inline.contains("private-detail"))
            }
        }
        let forbidden = AppErrorText(ChatError.http(403, nil, ""), context: .signIn)
        XCTAssertFalse(forbidden.inline.contains("停用"))
    }

    func testOnlyTheAllowanceKeepsTheServersReturnTime() {
        let detail = "5 小时额度不足，将从 12月22日 23:40（北京时间）起逐步恢复，也可以升级套餐"
        let text = AppErrorText(ChatError.http(429, "model_pool_exhausted", detail))
        XCTAssertEqual(text.title, L10n.text("额度不足"))
        XCTAssertEqual(text.message, detail)
        XCTAssertTrue(text.offersPlans)
    }

    func testNetworkFailuresAreToldApart() {
        let titles = [URLError.Code.notConnectedToInternet, .networkConnectionLost, .timedOut, .cannotConnectToHost, .serverCertificateUntrusted]
            .map { AppErrorText(URLError($0)) }
        XCTAssertEqual(Set(titles.map(\.title)).count, titles.count)
        XCTAssertTrue(titles.allSatisfy(\.canRetry))
        XCTAssertEqual(titles.first?.title, L10n.text("没有网络连接"))
        XCTAssertEqual(AppErrorText(URLError(.cannotFindHost), context: .customModel).title, L10n.text("无法连接到模型服务"))
    }

    func testLocalAndSystemErrorsHaveTheirOwnWords() {
        let errors: [Error] = [
            ChatError.invalidURL, ChatError.malformedResponse("UTF-8"), ChatError.upstream("vendor text"), ChatError.interrupted,
            ChatError.noModel, ChatError.storage, ChatError.credentials, StoreKitError.notAvailableInStorefront, StoreKitError.unknown,
            Product.PurchaseError.purchaseNotAllowed, Product.PurchaseError.productUnavailable, ASAuthorizationError(.unknown),
            ASAuthorizationError(.failed), CKError(.notAuthenticated), CKError(.quotaExceeded), CocoaError(.fileWriteOutOfSpace),
            CocoaError(.fileReadCorruptFile), ChatGPTAccountError.quota,
        ]
        for error in errors {
            let text = AppErrorText(error)
            XCTAssertNotEqual(text.title, vague, "\(error)")
            XCTAssertFalse(text.inline.contains("vendor text"))
            XCTAssertFalse(text.inline.contains("UTF-8"))
        }
    }

    func testAppWrittenMessagesKeepTheirWords() {
        let two = AppErrorText(ChatError.invalidResponse("图片里没有识别到文字。要让模型直接看图，请换一个支持图片的模型。"))
        XCTAssertEqual(two.title, "图片里没有识别到文字")
        XCTAssertEqual(two.message, "要让模型直接看图，请换一个支持图片的模型。")
        let one = AppErrorText(sentences: "An attachment can be up to 12.5 MB.")
        XCTAssertEqual(one, AppErrorText("An attachment can be up to 12.5 MB", canRetry: true))
        XCTAssertNotEqual(AppErrorText(ChatError.invalidResponse("")).title, "")
    }

    func testUnknownErrorsCarryANumberButNoInternals() {
        struct Secret: Error { let path = "/private/internal" }
        let unknown = AppErrorText(ChatError.http(418, "brand_new_code", "private-detail"))
        XCTAssertEqual(unknown.title, vague)
        XCTAssertTrue(unknown.message?.contains("HTTP 418") == true)
        XCTAssertEqual(AppErrorText(Secret()).message, L10n.text("请重试。如果一直出现，请联系支持。"))
        XCTAssertTrue(AppErrorText(NSError(domain: "NSOSStatusErrorDomain", code: -50)).message?.contains("NSOSStatusErrorDomain -50") == true)
    }

    func testWhatThePersonStoppedIsNotAnError() {
        for error in [CancellationError(), URLError(.cancelled), ASAuthorizationError(.canceled), StoreKitError.userCancelled, CocoaError(.userCancelled)] as [Error] {
            XCTAssertTrue(AppErrorText.isCancellation(error), "\(error)")
        }
        XCTAssertFalse(AppErrorText.isCancellation(URLError(.timedOut)))
    }

    // MARK: Through the HTTP client

    private func signInFailure(_ response: @escaping @Sendable () throws -> HTTPFixture) async -> Error? {
        TestURLProtocol.install { _ in try response() }
        let service = AuthService(baseURL: URL(string: "https://auth.fixture.invalid")!, client: TestURLProtocol.client())
        do { _ = try await service.signIn(account: "person@fixture.invalid", password: "fixture-password") }
        catch { return error }
        return nil
    }

    func testAnUnexpectedServerFailureShowsTheServersNumber() async throws {
        let failure = await signInFailure { try .json(["code": "internal_error", "detail": "服务暂时出错", "requestId": "a1b2c3d4-0001"], status: 500) }
        let text = AppErrorText(try XCTUnwrap(failure), context: .signIn)
        XCTAssertEqual(text.title, L10n.text("Covey 服务暂时出错"))
        XCTAssertTrue(text.message?.contains("a1b2c3d4-0001") == true)
        XCTAssertEqual(AppErrorText(try XCTUnwrap(failure), context: .customModel).title, L10n.text("模型服务暂时不可用"))
    }

    func testAnUnsafeServerNumberIsDropped() async throws {
        let failure = await signInFailure { try .json(["code": "internal_error", "requestId": "https://internal.invalid/x"], status: 500) }
        XCTAssertFalse(AppErrorText(try XCTUnwrap(failure)).inline.contains("internal.invalid"))
    }

    func testAGatewayChallengeIsNotReportedAsABannedAccount() async throws {
        let failure = await signInFailure {
            HTTPFixture(status: 403, headers: ["Content-Type": "text/html", "cf-mitigated": "challenge"], chunks: [Data("<html>Gateway</html>".utf8)])
        }
        guard case ChatError.http(403, "gateway_challenge", _) = try XCTUnwrap(failure) else { return XCTFail("Lost gateway classification") }
        XCTAssertEqual(AppErrorText(try XCTUnwrap(failure), context: .signIn).title, L10n.text("请求被安全检查拦截"))
    }

    func testAnExplicitServerCodeTakesPrecedenceOverAnExtraGatewayHeader() async throws {
        let failure = await signInFailure {
            var response = try HTTPFixture.json(["code": "ACCOUNT_BANNED", "detail": "Forbidden"], status: 403)
            response.headers["cf-mitigated"] = "challenge"
            return response
        }
        XCTAssertTrue(AppModel.isAccountBanned(try XCTUnwrap(failure)))
    }

    func testAMissingGoogleRouteIsReportedAsGoogleUnavailable() async throws {
        TestURLProtocol.install { _ in try .json(["detail": "Not found"], status: 404) }
        let service = AuthService(baseURL: URL(string: "https://auth.fixture.invalid")!, client: TestURLProtocol.client())
        do {
            _ = try await service.googleChallenge()
            XCTFail("A missing route cannot start Google authorization")
        } catch {
            XCTAssertEqual(AppErrorText(error, context: .signIn).title, L10n.text("\("Google") 登录暂不可用"))
        }
    }
}
