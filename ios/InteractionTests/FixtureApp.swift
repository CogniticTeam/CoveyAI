// Only compiled by test-interactions.py in a temporary UI-test host. Never part of the shipping target.
import SwiftUI
import ImageIO
import UniformTypeIdentifiers

struct ApprovedAIConsentFixture: AIDataConsentStorage {
    func aiDataConsents(owner: String) -> Set<String> { [] }
    func setAIDataConsents(_ consents: Set<String>, owner: String) {}
    func hasAIDataConsent(_ recipientID: String, owner: String) -> Bool { true }
}

// No physical microphone is used by gesture tests. The production factory creates MobileAudioRecorder.
@MainActor
final class InteractionAudioRecorder: MobileAudioRecording {
    var recording = false
    var preparing = false
    var completed: ((URL) -> Void)?
    var failed: ((String) -> Void)?
    private var began: Date?
    var elapsed: Double { began.map { Date().timeIntervalSince($0) } ?? 0 }
    var level: Double { recording ? 0.25 + 0.2 * sin(elapsed * 12) : 0 }
    func requestPermission() async -> Bool { true }
    func start() async { began = Date(); recording = true }
    func cancel() { recording = false; began = nil }
    func stop() {
        guard recording else { return }
        recording = false
        var data = Data("RIFF".utf8)
        func u32(_ n: UInt32) { var v = n.littleEndian; withUnsafeBytes(of: &v) { data.append(contentsOf: $0) } }
        func u16(_ n: UInt16) { var v = n.littleEndian; withUnsafeBytes(of: &v) { data.append(contentsOf: $0) } }
        u32(32_036); data.append(Data("WAVEfmt ".utf8)); u32(16); u16(1); u16(1); u32(16_000); u32(32_000); u16(2); u16(16)
        data.append(Data("data".utf8)); u32(32_000); data.append(Data(repeating: 0, count: 32_000))
        let url = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString + ".wav")
        do { try data.write(to: url); completed?(url) }
        catch { failed?("测试音频写入失败") }
    }
}

final class InteractionCredentials: CredentialStorage, @unchecked Sendable {
    private var values: [String: String] = [:]
    func string(for key: String) throws -> String? { values[key] }
    func set(_ value: String?, for key: String) throws { values[key] = value }
}

final class InteractionHTTP: URLProtocol, @unchecked Sendable {
    private let workLock = NSLock()
    private var streamTask: Task<Void, Never>?
    private var stopped = false
    private static let loginLock = NSLock()
    private static var loginAttempts = 0
    private static var codeRecipients = Set<String>()
    private static var documentUploads = 0
    private static var replyAttempts = 0
    private static var ttsAttempts = 0
    private static var asrFailed = false
    private static var quotaCardUsed = false
    private static var fixtureDeviceID: String?
    private static var fixtureOtherDeviceActive = true
    private static var removedPasskeys = Set<String>()
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let body: [String: Any]
        var status = 200
        if request.url?.path == "/mobile/moderation" {
            let value = ["allowed": true, "closed": false]
            let data = try! JSONSerialization.data(withJSONObject: value)
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type":"application/json"])!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data); client?.urlProtocolDidFinishLoading(self); return
        }
        if request.url?.path == "/tochat/deepseek/proxy/v1/tools/search", case let sent = requestJSON(), let type = sent["type"] as? String, type != "text" {
            let body: [String: Any], status: Int
            let query = sent["query"] as? String ?? "", arguments = CommandLine.arguments
            print("IMAGE_SEARCH", type, query, "image:", ((sent["image"] as? [String: Any])?["base64"] as? String)?.count ?? 0); fflush(stdout)
            if arguments.contains("--image-search-too-large") { status = 413; body = ["detail": "请求过大"] }
            else if arguments.contains("--image-search-blocked") { status = 400; body = ["error": ["message": "Content Exists Risk"]] }
            else {
                status = 200; body = ["type": "text_to_image", "results": arguments.contains("--image-search-empty") ? [] : (0..<10).map { number -> [String: Any] in
                    ["title": "示例图片 \(number + 1)", "url": "https://example.com/page-\(number)", "site_name": number == 1 ? NSNull() : "示例网站",
                     "image": ["url": "https://pictures.fixture.invalid/found-image/\(number)?size=full", "thumbnail_url": "https://pictures.fixture.invalid/found-image/\(number)", "image_alt": ""]]
                }]
            }
            let answer = try! JSONSerialization.data(withJSONObject: body), code = status
            DispatchQueue.global().asyncAfter(deadline: .now() + 2.5) { [self] in
                client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: code, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: answer); client?.urlProtocolDidFinishLoading(self)
            }
            return
        }
        switch request.url?.path {
        case "/mobile/devices" where CommandLine.arguments.contains("--device-settings-fixture"):
            if request.httpMethod == "POST" {
                let id = requestJSON()["id"] as? String
                Self.loginLock.withLock { Self.fixtureDeviceID = id }
                body = ["ok": true]
            } else {
                let devices = Self.loginLock.withLock {
                    var rows: [[String: Any]] = []
                    if let id = Self.fixtureDeviceID {
                        rows.append(["id": id, "name": "Fixture iPhone", "platform": "ios", "updated_at": 1_790_000_000_000.0])
                    }
                    if Self.fixtureOtherDeviceActive {
                        rows.append(["id": "fixture-mac", "name": "Fixture Mac", "platform": "macos", "updated_at": 1_789_990_000_000.0])
                    }
                    return rows
                }
                body = ["devices": devices]
            }
        case "/mobile/devices/fixture-mac" where CommandLine.arguments.contains("--device-settings-fixture") && request.httpMethod == "DELETE":
            Self.loginLock.withLock { Self.fixtureOtherDeviceActive = false }
            body = ["ok": true]
        // `--passkeys-fixture`: two passkeys; `--passkeys-none` starts empty, `--passkeys-old-session` asks for the password ("fixture-pass").
        case "/account/passkeys" where CommandLine.arguments.contains("--passkeys-fixture"):
            let removed = Self.loginLock.withLock { Self.removedPasskeys }
            let rows: [[String: Any]] = CommandLine.arguments.contains("--passkeys-none") ? [] : [
                ["id": "Zml4dHVyZS1tYWMtcGFzc2tleQ", "label": "Covey for Mac", "created_at": "2026-12-12T09:20:00.000Z", "last_used_at": "2026-12-26T14:05:00.000Z"],
                ["id": "Zml4dHVyZS1waG9uZS1wYXNza2V5", "label": "Covey for iPhone", "created_at": "2026-12-27T01:10:00.000Z", "last_used_at": NSNull()]
            ]
            body = ["passkeys": rows.filter { !removed.contains($0["id"] as! String) }]
        case let path? where path.hasPrefix("/account/passkeys/") && request.httpMethod == "DELETE":
            if CommandLine.arguments.contains("--passkeys-old-session"), requestJSON()["password"] as? String != "fixture-pass" {
                status = 403; body = ["code": "wrong_password", "detail": "当前密码不正确"]
            } else {
                Self.loginLock.withLock { _ = Self.removedPasskeys.insert(String(path.dropFirst("/account/passkeys/".count))) }
                body = ["ok": true]
            }
        case "/auth/passkeys/start" where CommandLine.arguments.contains("--passkeys-fixture"):
            if CommandLine.arguments.contains("--passkeys-old-session"), requestJSON()["purpose"] as? String == "register", requestJSON()["password"] as? String != "fixture-pass" {
                status = 403; body = ["code": "password_required", "detail": "请输入当前密码"]
            } else { body = ["id": "fixture-passkey-flow", "pollSecret": "fixture-passkey-secret"] }
        case "/auth/passkeys/options" where CommandLine.arguments.contains("--passkeys-fixture"):
            body = ["id": "fixture-passkey-challenge", "options": [
                "challenge": "Zml4dHVyZS1jaGFsbGVuZ2UtZml4dHVyZQ", "rpId": "cogniticteam.com", "rp": ["id": "cogniticteam.com", "name": "Covey"],
                "user": ["id": "Zml4dHVyZS11c2Vy", "name": "layout@fixture.invalid", "displayName": "布局测试"], "excludeCredentials": []
            ] as [String: Any]]
        case "/auth/desktop-qr/inspect":
            if (requestJSON()["scanToken"] as? String)?.hasPrefix("e") == true { status = 410; body = ["error": ["code": "qr_expired", "message": "二维码已过期。"]] }
            else { body = ["code": "482913", "provider": CommandLine.arguments.contains("--qr-provider-missing") ? "github" : NSNull(), "canApprove": !CommandLine.arguments.contains("--qr-provider-missing")] }
        case "/auth/desktop-qr/approve": body = ["ok": true]
        case "/geo":
            let edgeResponds = CommandLine.arguments.contains("--mainland-geo-fixture")
                && request.url?.host == "geo.ohfun.online"
            status = edgeResponds ? 200 : 503
            body = ["country": edgeResponds ? "CN" as Any : NSNull()]
        case "/mobile/region-access" where CommandLine.arguments.contains("--region-closed-fixture"): body = ["restricted": true]
        case "/tochat/images/quota":
            let now = Date().timeIntervalSince1970 * 1000
            body = ["available": CommandLine.arguments.contains("--image-quota-empty") ? 0 : 30, "limit": 30, "day": "2026-11-15", "server_now": now, "resets_at": now + 3_600_000]
        case "/tochat/images/generations":
            let value = requestJSON(), now = Date().timeIntervalSince1970 * 1000
            body = ["request_id": value["request_id"] ?? "", "status": "complete", "model": value["model"] ?? "", "url": "https://images.fixture.invalid/generated.png", "quota": ["available": 29.5, "limit": 30, "day": "2026-11-15", "server_now": now, "resets_at": now + 3_600_000]]
        case let path? where path.hasPrefix("/tochat/images/v1/"):
            ImageServiceFixture.shared.answer(self, path: String(path.dropFirst("/tochat/images/v1/".count)), body: ["POST", "PUT"].contains(request.httpMethod) && !path.contains("/uploads") ? requestJSON() : [:])
            return
        case "/generated.png":
            guard request.value(forHTTPHeaderField: "Authorization") == nil else { client?.urlProtocol(self, didFailWithError: URLError(.userAuthenticationRequired)); return }
            let renderer = UIGraphicsImageRenderer(size: CGSize(width: 256, height: 256))
            let data = renderer.pngData { context in
                UIColor.systemGreen.setFill(); context.fill(CGRect(x: 0, y: 0, width: 256, height: 256))
            }
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "image/png"])!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data); client?.urlProtocolDidFinishLoading(self); return
        case "/files", "/tochat/deepseek/proxy/files":
            Self.loginLock.lock(); Self.documentUploads += 1; let number = Self.documentUploads; Self.loginLock.unlock()
            if CommandLine.arguments.contains("--document-draft"), number > 1 {
                status = 503; body = ["error": "Repeated upload must reuse the saved file reference"]
            } else {
                body = ["id": "file-api-native-document", "purpose": "rich_layout_recognition", "expires_at": 4102444800]
            }
        case "/quota/overview":
            guard request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture-not-a-real-token" else {
                status = 401
                body = ["detail": "Fixture quota requires the Covey account"]
                break
            }
            let used = Self.loginLock.withLock { Self.quotaCardUsed }
            let now = Date()
            let cardID = String(repeating: "f", count: 32)
            body = [
                "subscription": CommandLine.arguments.contains("--holiday-promotion")
                    ? ["planId": "pro", "name": "Pro", "source": "promotion", "promotionId": "holiday-fixture-pro",
                       "expiresAt": CommandLine.arguments.contains("--new-year-gift") ? "2027-01-15T15:59:59.000Z" : now.addingTimeInterval(19.5 * 3600).ISO8601Format()]
                    : ["planId": "pro", "name": "Covey Pro", "expiresAt": now.addingTimeInterval(86400 * 30).ISO8601Format()],
                "workAllowed": true,
                "windows": [
                    ["key": "fiveHour", "remainingPercent": used ? 100 : 77, "limitCredits": 200,
                     "availableCredits": used ? 200 : 154, "resetAt": now.addingTimeInterval(7200).ISO8601Format()],
                    ["key": "week", "remainingPercent": used ? 100 : 77, "limitCredits": 900,
                     "availableCredits": used ? 900 : 693, "resetAt": now.addingTimeInterval(86400 * 6).ISO8601Format()],
                ],
                "cards": [["id": cardID, "expires_at": now.addingTimeInterval(86400 * 30).timeIntervalSince1970 * 1000,
                           "status": used ? "used" : "available"]],
                "history": used ? [["id": "fixture-reset", "card_id": cardID, "created_at": now.timeIntervalSince1970 * 1000]] : [],
            ]
        case "/quota/cards/use":
            guard request.httpMethod == "POST",
                  request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture-not-a-real-token",
                  requestJSON()["cardId"] as? String == String(repeating: "f", count: 32) else {
                status = 400
                body = ["detail": "Fixture reset needs the authenticated card"]
                break
            }
            let accepted = Self.loginLock.withLock {
                guard !Self.quotaCardUsed else { return false }
                Self.quotaCardUsed = true
                return true
            }
            status = accepted ? 200 : 400
            body = accepted ? ["ok": true] : ["code": "card_unavailable"]
        case "/auth/apple": body = ["linked": false]
        case "/mobile/reports":
            let report = requestJSON()
            if (report["content"] as? String)?.hasPrefix("image: img_") != true || UUID(uuidString: report["messageID"] as? String ?? "") == nil { status = 400 }
            body = ["ok": true, "id": "F95E91CF-E5BD-471A-B93E-DA4455A638C6"]
        case "/mobile/entitlements":
            body = ["internal": false, "unlimited": false, "moderationExempt": false]
        case "/v1/tools/tts", "/tochat/deepseek/proxy/v1/tools/tts":
            if CommandLine.arguments.contains("--tts-voice-fixture"), requestJSON()["voice_id"] as? String != "tide" {
                client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 422, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: Data("{}".utf8)); client?.urlProtocolDidFinishLoading(self); return
            }
            Self.loginLock.lock(); Self.ttsAttempts += 1; let number = Self.ttsAttempts; Self.loginLock.unlock()
            if CommandLine.arguments.contains("--tts-cache-fixture"), number > 1 {
                client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 503, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: Data("{}".utf8)); client?.urlProtocolDidFinishLoading(self); return
            }
            var data = Data("RIFF".utf8)
            func u32(_ n: UInt32) { var v = n.littleEndian; withUnsafeBytes(of: &v) { data.append(contentsOf: $0) } }
            func u16(_ n: UInt16) { var v = n.littleEndian; withUnsafeBytes(of: &v) { data.append(contentsOf: $0) } }
            let isPCM = requestJSON()["format"] as? String == "pcm"
            if isPCM { data = Data(repeating: 0, count: 144_000) }
            else {
                u32(96_036); data.append(Data("WAVEfmt ".utf8)); u32(16); u16(1); u16(1); u32(16_000); u32(32_000); u16(2); u16(16)
                data.append(Data("data".utf8)); u32(96_000); data.append(Data(repeating: 0, count: 96_000))
            }
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": isPCM ? "audio/pcm; rate=24000; bits=16; channels=1" : "audio/wav"])!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data); client?.urlProtocolDidFinishLoading(self); return
        case "/tochat/feedback":
            let data: Data
            if let value = request.httpBody { data = value }
            else if let stream = request.httpBodyStream {
                stream.open(); defer { stream.close() }; var value = Data(); var buffer = [UInt8](repeating: 0, count: 4096)
                while stream.hasBytesAvailable { let count = stream.read(&buffer, maxLength: buffer.count); if count <= 0 { break }; value.append(contentsOf: buffer.prefix(count)) }
                data = value
            } else { data = Data() }
            let sent = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            body = ["ok": true, "id": "F95E91CF-E5BD-471A-B93E-DA4455A638C6", "rating": sent?["rating"] as? Int ?? -1]
        case let path? where path.hasPrefix("/found-image/"):
            // The pictures of an image search. The fourth one has gone from the service.
            let number = Int(path.dropFirst("/found-image/".count)) ?? 0
            if number == 4 { status = 404; body = [:]; break }
            let size = [CGSize(width: 900, height: 600), CGSize(width: 600, height: 900), CGSize(width: 800, height: 800)][number % 3]
            let picture = UIGraphicsImageRenderer(size: size).image { context in
                UIColor(hue: CGFloat(number) / 12, saturation: 0.45, brightness: 0.8, alpha: 1).setFill(); context.fill(CGRect(origin: .zero, size: size))
                UIColor(white: 1, alpha: 0.8).setFill(); context.cgContext.fillEllipse(in: CGRect(x: size.width / 2 - 150, y: size.height / 2 - 150, width: 300, height: 300))
            }.jpegData(compressionQuality: 0.8)!
            DispatchQueue.global().asyncAfter(deadline: .now() + 0.3 + Double(number) * 0.15) { [self] in
                client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "image/jpeg"])!, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: picture); client?.urlProtocolDidFinishLoading(self)
            }
            return
        case "/v1/tools/search", "/tochat/deepseek/proxy/v1/tools/search": body = ["results": [["title": "联网测试来源", "url": "https://example.com/search-source", "summary": "实际检索提供给当前模型的参考材料。"]]]
        case "/tochat/deepseek/direct": body = ["api_key": "fixture-official-deepseek-key"]
        case "/auth/check":
            body = ["registered": requestJSON()["account"] as? String != "signup@fixture.invalid"]
        case "/auth/email-code":
            let values = requestJSON()
            let recipient = values["email"] as? String ?? ""
            if values["purpose"] as? String == "login", !recipient.isEmpty {
                let firstSend = Self.loginLock.withLock { Self.codeRecipients.insert(recipient).inserted }
                let canSend = firstSend && !CommandLine.arguments.contains("--login-email-cooldown")
                status = canSend ? 200 : 429
                body = canSend ? ["ok": true] : ["code": "email_cooldown"]
            } else {
                if let purpose = values["purpose"] as? String { Self.loginLock.withLock { _ = Self.codeRecipients.insert(purpose + ":" + recipient) } }
                body = ["ok": true]
            }
        // Like the server: only a code sent for "reset" counts.
        case "/auth/reset-verify":
            let values = requestJSON(), recipient = values["email"] as? String ?? ""
            if Self.loginLock.withLock({ Self.codeRecipients.contains("reset:" + recipient) }), values["code"] as? String == "123456" {
                body = ["resetToken": "fixture-reset-token"]
            } else { status = 400; body = ["code": "invalid_code"] }
        case "/auth/reset-password":
            let values = requestJSON(), valid = values["resetToken"] as? String == "fixture-reset-token" && (values["password"] as? String ?? "").count >= 8
            status = valid ? 200 : 400; body = valid ? ["ok": true] : ["code": "invalid_password"]
        case "/auth/email-login":
            let values = requestJSON()
            let recipient = values["email"] as? String ?? ""
            let sentCode = Self.loginLock.withLock { Self.codeRecipients.contains(recipient) }
            if sentCode, values["code"] as? String == "123456" {
                body = ["token": "fixture-persisted-login-token"]
            } else {
                status = 400
                body = ["code": "invalid_code"]
            }
        case "/auth/google/challenge" where CommandLine.arguments.contains("--hold-google-sign-in"):
            let task = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(8)) } catch { return }
                guard let self, let url = self.request.url, !Task.isCancelled else { return }
                let response = HTTPURLResponse(url: url, statusCode: 404, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
                self.client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
                self.client?.urlProtocol(self, didLoad: Data(#"{"detail":"Not found"}"#.utf8))
                self.client?.urlProtocolDidFinishLoading(self)
            }
            workLock.lock()
            if stopped { task.cancel() }
            else { streamTask = task }
            workLock.unlock()
            return
        case "/auth/google/challenge" where CommandLine.arguments.contains("--google-route-missing"):
            status = 404
            body = ["detail": "Not found"]
        case "/mobile/guest/chat":
            let messages = requestJSON()["messages"] as? [[String: String]]
            guard request.value(forHTTPHeaderField: "Authorization") == nil,
                  messages?.last?["role"] == "user" else {
                client?.urlProtocol(self, didFailWithError: URLError(.userAuthenticationRequired))
                return
            }
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil,
                                           headerFields: ["Content-Type": "text/event-stream"])!
            let chunk = #"data: {"choices":[{"index":0,"delta":{"content":"游客测试回复"},"finish_reason":"stop"}]}"#
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data((chunk + "\n\ndata: [DONE]\n\n").utf8))
            client?.urlProtocolDidFinishLoading(self)
            return
        case "/auth/login": body = ["token": "fixture-persisted-login-token"]
        case "/auth/logout": body = ["ok": true]
        case "/v1/tools/asr", "/tochat/deepseek/proxy/v1/tools/asr":
            // The first recognition fails, the next one works.
            if CommandLine.arguments.contains("--failing-asr-fixture") {
                let first = Self.loginLock.withLock { () -> Bool in defer { Self.asrFailed = true }; return !Self.asrFailed }
                if first { status = 503 }
            }
            body = ["text": CommandLine.arguments.contains("--empty-asr-fixture") ? " \n" : ProcessInfo.processInfo.environment["FIXTURE_ASR_TEXT"] ?? "语音手势测试"]
        case "/auth/me":
            if CommandLine.arguments.contains("--offline-saved-login-fixture") {
                let task = Task { [weak self] in
                    do { try await Task.sleep(for: .seconds(7)) } catch { return }
                    guard let self, let url = self.request.url, !Task.isCancelled else { return }
                    let response = HTTPURLResponse(url: url, statusCode: 503, httpVersion: nil,
                                                   headerFields: ["Content-Type": "application/json"])!
                    self.client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
                    self.client?.urlProtocol(self, didLoad: Data(#"{"detail":"temporary network failure"}"#.utf8))
                    self.client?.urlProtocolDidFinishLoading(self)
                }
                workLock.lock(); if stopped { task.cancel() } else { streamTask = task }; workLock.unlock()
                return
            }
            if CommandLine.arguments.contains("--transient-session-fixture") {
                Self.loginLock.lock(); Self.loginAttempts += 1; let attempt = Self.loginAttempts; Self.loginLock.unlock()
                if attempt <= 2 { status = 503; body = ["detail": "temporary network failure"] }
                else { body = ["id": 42, "email": "layout@fixture.invalid", "username": "布局测试", "banned": false] }
            } else if CommandLine.arguments.contains("--persistent-login-fixture") &&
                (CommandLine.arguments.contains("--reject-saved-login") || request.value(forHTTPHeaderField: "Authorization") != "Bearer fixture-persisted-login-token") {
                status = 401; body = ["detail": "fixture session expired"]
            } else { body = ["id": 42, "email": "layout@fixture.invalid", "username": "布局测试", "banned": CommandLine.arguments.contains("--banned-account-fixture")] }
        case "/tochat/quota": body = ["enabled": true, "models": [["id": "deepseek-flash", "name": "DeepSeek Flash", "enabled": true, "allowed": true, "modes": ["chat"], "efforts": ["low", "medium", "high"], "schedule": ["period": "offpeak", "peakMultiple": 2, "nextChangeAt": ISO8601DateFormatter.string(from: .now.addingTimeInterval(5400), timeZone: .gmt, formatOptions: [.withInternetDateTime, .withFractionalSeconds]), "offsetMinutes": 480, "windows": [["09:00", "12:00"], ["14:00", "18:00"]]] as [String: Any]], ["id": "doubao-seed-2-1-lite-260915", "name": "Doubao Seed 2.1 Lite", "enabled": true, "allowed": true, "modes": ["chat"], "efforts": ["low", "medium", "high", "max"], "input_modalities": ["text", "image", "video"]]]]
        case "/tochat/v1/chat/completions", "/v1/chat/completions", "/chat/completions":
            // Read by fold tests: a layout change must never resend a model request.
            print("FIXTURE_CHAT_REQUEST path=\(request.url?.path ?? "")")
            if CommandLine.arguments.contains("--allowance-used-up") {
                let chinese = request.value(forHTTPHeaderField: "Accept-Language")?.hasPrefix("zh") == true
                status = 429
                body = ["code": "model_pool_exhausted", "detail": chinese ? "5 小时额度不足，将从 12月22日 23:40（北京时间）起逐步恢复，也可以升级套餐"
                    : "Not enough of your 5-hour allowance is left. It starts to come back on Dec 22, 23:40 (UTC+8). You can also upgrade your plan."]
                break
            }
            if CommandLine.arguments.contains("--chat-offline") {
                client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
                return
            }
            if CommandLine.arguments.contains("--chat-error-fixture") {
                status = 503
                body = ["detail": "fixture upstream error detail"]
                break
            }
            if CommandLine.arguments.contains("--document-draft") {
                let payload = requestJSON(), messages = payload["messages"] as? [[String: Any]] ?? []
                let hasDocument = messages.contains { message in
                    (message["content"] as? [[String: Any]] ?? []).contains { $0["type"] as? String == "file" && $0["file_id"] as? String == "file-api-native-document" }
                }
                if !hasDocument { client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse)); return }
            }
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "text/event-stream"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            if CommandLine.arguments.contains("--image-stages-fixture"), (requestJSON()["messages"] as? [[String: Any]])?.last?["role"] as? String != "tool" {
                if requestJSON()["model"] as? String == OfficialChatPolicy.modelID, requestJSON()["safety_check"] == nil {
                    emitImageTool(prompt: "森林图片", reference: false); client?.urlProtocolDidFinishLoading(self)
                } else { startImageNarration() }
                return
            }
            if CommandLine.arguments.contains("--thinking-search-progress-fixture") { startThinkingSearchReply(); return }
            if CommandLine.arguments.contains("--background-reply-fixture") { startBackgroundReply(); return }
            if CommandLine.arguments.contains("--stream-scroll-fixture") {
                startStreamingReply()
                return
            }
            if PerformanceBench.isRequested {
                startBenchReply()
                return
            }
            if CommandLine.arguments.contains("--reply-ink-fixture") {
                let asked = ((requestJSON()["messages"] as? [[String: Any]])?.last { $0["role"] as? String == "user" })?["content"] as? String ?? ""
                startInkReply(asked)
                return
            }
            let payloadBody = requestJSON()
            let rows = payloadBody["messages"] as? [[String: Any]] ?? []
            if rows.last?["role"] as? String == "tool" {
                if (rows.last?["content"] as? String)?.contains("pending_review") == true {
                    if CommandLine.arguments.contains("--image-stages-fixture") { startImageNarration(includeTool: false) }
                    else { emit("附件测试回答"); emitFinish() }
                    return
                }
                let payload = "data: {\"choices\":[{\"delta\":{\"content\":\"图片结果已返回。\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"
                client?.urlProtocol(self, didLoad: Data(payload.utf8)); client?.urlProtocolDidFinishLoading(self); return
            }
            let userContent = rows.last(where: { $0["role"] as? String == "user" })?["content"]
            let userText = userContent as? String ?? (userContent as? [[String: Any]] ?? []).compactMap { $0["text"] as? String }.joined(separator: "\n")
            let mockImageRequest = ["森林中的小屋", "画一只可爱的橘猫", "画一只小猫", "画一片森林", "做一张春日咖啡店海报", "把刚才那张海报改成黑白"].contains { userText.hasPrefix($0) }
            if mockImageRequest {
                emit("附件测试回答")
                emitImageTool(prompt: userText.components(separatedBy: "\n").first ?? userText, reference: userText.hasPrefix("把刚才"))
                client?.urlProtocolDidFinishLoading(self); return
            }
            let final = CommandLine.arguments.contains("--deepseek-chat-fixture") ? #"{"title":"新会话标题","annotations":[{"type":"url_citation","url_citation":{"url":"https://example.com/reference","title":"测试资料","start_index":0,"end_index":2}}]}"# : "{}"
            Self.loginLock.lock(); Self.replyAttempts += 1; let number = Self.replyAttempts; Self.loginLock.unlock()
            let answer = CommandLine.arguments.contains("--reply-versions-fixture") ? "第\(number)版回答" : "附件测试回答"
            let payload = "data: {\"choices\":[{\"delta\":{\"content\":\"\(answer)\"}}]}\n\ndata: {\"choices\":[{\"delta\":\(final),\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":5,\"total_tokens\":15}}\n\ndata: [DONE]\n\n"
            client?.urlProtocol(self, didLoad: Data(payload.utf8))
            client?.urlProtocolDidFinishLoading(self)
            return
        default:
            client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL))
            return
        }
        if CommandLine.arguments.contains("--image-stages-fixture"), request.url?.path == "/tochat/images/generations" {
            startImageReceipt(body); return
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        let data = try! JSONSerialization.data(withJSONObject: body)
        let deliver = { [self] in
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        }
        // `--slow-load 3` holds back the account pages' reads, so their loading placeholders can be seen.
        let slow = CommandLine.arguments.lastIndex(of: "--slow-load").flatMap { CommandLine.arguments.indices.contains($0 + 1) ? Double(CommandLine.arguments[$0 + 1]) : nil } ?? 0
        // `--opening-wait 2` answers the saved login late, as a slow network would, to see the opening.
        if request.url?.path == "/auth/me", let index = CommandLine.arguments.firstIndex(of: "--opening-wait"), CommandLine.arguments.indices.contains(index + 1),
           let wait = Double(CommandLine.arguments[index + 1]) {
            DispatchQueue.global().asyncAfter(deadline: .now() + wait) { deliver() }
            return
        }
        guard slow > 0, request.httpMethod == "GET", ["/mobile/devices", "/quota/overview"].contains(request.url?.path ?? "") else { deliver(); return }
        DispatchQueue.global().asyncAfter(deadline: .now() + slow) { [self] in
            workLock.lock(); let gone = stopped; workLock.unlock()
            if !gone { deliver() }
        }
    }
    private func requestJSON() -> [String: Any] {
        var data = request.httpBody ?? Data()
        if data.isEmpty, let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }; var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }; data.append(contentsOf: buffer.prefix(count))
            }
        }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    }

    private func emitImageTool(prompt: String, reference: Bool) {
        let arguments = String(decoding: try! JSONSerialization.data(withJSONObject: [
            "prompt": prompt, "use_reference_image": reference
        ]), as: UTF8.self)
        let event: [String: Any] = ["choices": [["delta": ["tool_calls": [["index": 0, "id": "fixture-image-tool", "type": "function", "function": ["name": "generate_image", "arguments": arguments]]]], "finish_reason": "tool_calls"]]]
        let json = String(data: try! JSONSerialization.data(withJSONObject: event), encoding: .utf8)!
        client?.urlProtocol(self, didLoad: Data(("data: " + json + "\n\ndata: [DONE]\n\n").utf8))
    }

    private func emitFinish() {
        client?.urlProtocol(self, didLoad: Data("data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    private func startImageNarration(includeTool: Bool = true) {
        let task = Task { [weak self] in
            guard let self else { return }
            self.emit("我会先描绘构图，")
            do { try await Task.sleep(for: .seconds(4)) } catch { return }
            self.emit("再为你生成图片。")
            if includeTool {
                self.emitImageTool(prompt: "森林图片", reference: false)
                self.client?.urlProtocolDidFinishLoading(self)
            } else { self.emitFinish() }
        }
        workLock.lock(); if stopped { task.cancel() } else { streamTask = task }; workLock.unlock()
    }

    private func startImageReceipt(_ body: [String: Any]) {
        let data = try! JSONSerialization.data(withJSONObject: body)
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
        let task = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(4)) } catch { return }
            guard let self, !Task.isCancelled else { return }
            self.client?.urlProtocol(self, didLoad: data)
            self.client?.urlProtocolDidFinishLoading(self)
        }
        workLock.lock(); if stopped { task.cancel() } else { streamTask = task }; workLock.unlock()
    }

    private func startBackgroundReply() {
        let task = Task { [weak self] in
            guard let self else { return }
            self.emit(CommandLine.arguments.contains("--reply-notice-fixture") ? "好的！" : "回答已开始。")
            do {
                for _ in 0..<80 {
                    let background = await MainActor.run { UIApplication.shared.applicationState == .background }
                    if background {
                        try await Task.sleep(for: .seconds(1))
                        guard await MainActor.run(body: { UIApplication.shared.applicationState == .background }) else { return }
                        if CommandLine.arguments.contains("--reply-notice-fixture") {
                            let title = "data: {\"choices\":[{\"delta\":{\"title\":\"周末行程安排\"}}]}\n\n"
                            self.client?.urlProtocol(self, didLoad: Data(title.utf8))
                            self.emit("\n\n## 建议\n**周六**上午逛植物园，下午去[河边步道](https://example.com/walk)骑车。周日适合在家休息。\n")
                            self.emitFinish()
                            return
                        }
                        self.emit("后台已继续回答。")
                        self.emitFinish()
                        return
                    }
                    try await Task.sleep(for: .milliseconds(100))
                }
                self.client?.urlProtocol(self, didFailWithError: URLError(.timedOut))
            } catch { return }
        }
        workLock.withLock { if stopped { task.cancel() } else { streamTask = task } }
    }

    private func startThinkingSearchReply() {
        let task = Task { [weak self] in
            guard let self else { return }
            let events: [[String: Any]] = [
                ["choices": [["delta": ["reasoning_content": "正在检查这个问题的关键事实。"]]]],
                ["choices": [["server_tool_event": ["type": "call_started", "step": 0, "call": ["id": "s1", "action": ["type": "search", "queries": ["公开资料"]]]], "delta": [:]]]],
                ["choices": [["server_tool_event": ["type": "call_completed", "step": 0, "call": ["id": "s1", "status": "completed", "sources": [["url": "https://example.com/a", "title": "第一条资料"], ["url": "https://example.org/b", "title": "第二条资料"]]]], "delta": [:]]]],
                ["choices": [["delta": ["reasoning_content": "搜索资料后，继续检查页面内容。"]]]],
                ["choices": [["server_tool_event": ["type": "call_started", "step": 1, "call": ["id": "b1", "action": ["type": "open"]]], "delta": [:]]]],
                ["choices": [["server_tool_event": ["type": "call_completed", "step": 1, "call": ["id": "b1", "status": "completed", "sources": [["url": "https://example.com/a", "title": "页面甲"], ["url": "https://example.org/b", "title": "页面乙"]]]], "delta": [:]]]],
                ["choices": [["server_tool_event": ["type": "call_started", "step": 2, "call": ["id": "s2", "action": ["type": "search", "queries": ["补充资料"]]]], "delta": [:]]]],
                ["choices": [["server_tool_event": ["type": "call_completed", "step": 2, "call": ["id": "s2", "status": "completed", "sources": [["url": "https://example.com/a"], ["url": "https://example.org/b"], ["url": "https://example.net/c", "title": "补充资料"]]]], "delta": [:]]]],
                ["choices": [["delta": ["reasoning_content": "核对完成，准备回答。"]]]]
            ]
            for (index, event) in events.enumerated() {
                guard !Task.isCancelled else { return }
                let data = try! JSONSerialization.data(withJSONObject: event)
                self.client?.urlProtocol(self, didLoad: Data(("data: " + String(data: data, encoding: .utf8)! + "\n\n").utf8))
                do { try await Task.sleep(for: .seconds(index == 1 ? 3 : 1)) } catch { return }
            }
            do { try await Task.sleep(for: .seconds(3)) } catch { return }
            self.emit("核查完成。")
            self.client?.urlProtocol(self, didLoad: Data("data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n".utf8))
            self.client?.urlProtocol(self, didLoad: Data("data: [DONE]\n\n".utf8)); self.client?.urlProtocolDidFinishLoading(self)
        }
        workLock.lock(); if stopped { task.cancel() } else { streamTask = task }; workLock.unlock()
    }

    /// Replies for looking at how text is written: uneven pieces with pauses, as a network delivers them. No model is called.
    static func inkReply(_ asked: String) -> (thinking: String, answer: String) {
        if asked.contains("代码") {
            return ("", """
            可以用一个很短的函数来算两个日期之间的天数：

            ```python
            from datetime import date

            def days_between(start: date, end: date) -> int:
                # 两个日期之间相隔的天数
                if end < start:
                    start, end = end, start
                return (end - start).days

            print(days_between(date(2026, 12, 25), date(2027, 2, 6)))
            ```

            运行后会输出 `43`。如果要把**起止两天都算进去**，在结果上加一即可。
            """)
        }
        if asked.contains("表格") {
            return ("", """
            三种出行方式的对比如下：

            | 方式 | 用时 | 费用 | 适合 |
            |---|---|---|---|
            | 高铁 | 4 小时 30 分 | 553 元 | 想在路上休息 |
            | 飞机 | 2 小时 10 分 | 约 900 元 | 时间紧 |
            | 自驾 | 12 小时 | 约 700 元 | 多人同行、行李多 |

            如果只有两个人，**高铁**最省心。
            """)
        }
        if asked.contains("思考") {
            return ("用户想知道周末去哪里。先看季节：十二月底，北方很冷，南方温和。\n\n再看时间：只有两天，路程不宜超过三小时。综合起来，近处的古镇或温泉比较合适。",
                    "这个周末适合去**近处的温泉小镇**：路上不到两小时，白天逛老街，晚上泡温泉，两天正好。\n\n- 周六上午出发，中午到\n- 周日午饭后返回，避开晚高峰")
        }
        if asked.contains("公式") {
            return ("", #"""
            ## 一元二次方程 $ax^2+bx+c=0$

            当 $a \neq 0$ 时，**判别式** \(\Delta = b^2 - 4ac\) 决定根的个数，单价仍是 $5 到 $8，代码 `$x$` 不变。求根公式：

            \[
            x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}
            \]

            1. 平均值 $\bar{x} = \frac{1}{n}\sum_{i=1}^{n} x_i$，写在一行里。
            2. 矩阵：

            $$
            A = \begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}, \quad f(x) = \begin{cases} x^2, & x \ge 0 \\ -x, & \text{其他} \end{cases}
            $$

            很长的公式可以左右滑动：

            $$\int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}, \qquad \sum_{n=1}^{\infty} \frac{1}{n^2} = \frac{\pi^2}{6}, \qquad \lim_{x \to 0} \frac{\sin x}{x} = 1$$

            | 量 | 公式 |
            | --- | --- |
            | 动能 | $E_k = \frac{1}{2}mv^2$ |
            | 绝对值 | $|x|$ |

            > 反应：$\ce{2H2 + O2 -> 2H2O}$，写错的 \(\frac{a\) 显示原文。
            """#)
        }
        if asked.contains("长") {
            return ("", (1...3).map(PerformanceBench.answer).joined(separator: "\n\n"))
        }
        return ("", "好的，明天上午十点提醒你开会。需要我顺便把会议资料整理成一页摘要吗？")
    }

    private func startInkReply(_ asked: String) {
        let task = Task { [weak self] in
            // `--reply-ink-script <file>`: the reply and when each piece of it arrives, as `[[milliseconds, "text"], …]`,
            // to play a reply with the timing of a recording.
            if let index = CommandLine.arguments.firstIndex(of: "--reply-ink-script"), CommandLine.arguments.count > index + 1,
               let data = FileManager.default.contents(atPath: CommandLine.arguments[index + 1]),
               let steps = try? JSONSerialization.jsonObject(with: data) as? [[Any]] {
                try? await Task.sleep(for: .milliseconds(1400))
                let start = ContinuousClock.now
                for step in steps {
                    guard let time = step.first as? Double else { continue }
                    do { try await Task.sleep(until: start + .milliseconds(time), tolerance: .milliseconds(1)) } catch { return }
                    guard let self, !Task.isCancelled else { return }
                    // An object instead of a text is sent as it is: thinking, searches, an error.
                    if let event = step.last as? [String: Any], let data = try? JSONSerialization.data(withJSONObject: event) {
                        self.client?.urlProtocol(self, didLoad: Data("data: ".utf8) + data + Data("\n\n".utf8))
                    } else if let piece = step.last as? String { self.emit(piece) }
                }
                guard let self, !Task.isCancelled else { return }
                self.client?.urlProtocol(self, didLoad: Data("data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n".utf8))
                self.client?.urlProtocolDidFinishLoading(self)
                return
            }
            let reply = Self.inkReply(asked)
            func pieces(_ text: String) -> [String] {
                var result: [String] = [], rest = Substring(text), step = 0
                while !rest.isEmpty {
                    let size = [3, 9, 5, 14, 2, 7, 18, 4][step % 8]
                    result.append(String(rest.prefix(size))); rest = rest.dropFirst(size); step += 1
                }
                return result
            }
            do {
                try await Task.sleep(for: .milliseconds(1400))
                for (index, piece) in pieces(reply.thinking).enumerated() {
                    guard let self, !Task.isCancelled else { return }
                    let data = try! JSONSerialization.data(withJSONObject: ["choices": [["delta": ["reasoning_content": piece]]]])
                    self.client?.urlProtocol(self, didLoad: Data(("data: " + String(data: data, encoding: .utf8)! + "\n\n").utf8))
                    try await Task.sleep(for: .milliseconds(index % 7 == 6 ? 420 : [60, 150, 40, 110][index % 4]))
                }
                if !reply.thinking.isEmpty { try await Task.sleep(for: .milliseconds(900)) }
                for (index, piece) in pieces(reply.answer).enumerated() {
                    guard let self, !Task.isCancelled else { return }
                    self.emit(piece)
                    try await Task.sleep(for: .milliseconds(index % 9 == 8 ? 380 : [50, 120, 30, 90][index % 4]))
                }
            } catch { return }
            guard let self, !Task.isCancelled else { return }
            self.client?.urlProtocol(self, didLoad: Data("data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n".utf8))
            self.client?.urlProtocolDidFinishLoading(self)
        }
        workLock.lock()
        if stopped { task.cancel() } else { streamTask = task }
        workLock.unlock()
    }

    /// About 300 characters a second in small pieces, as a fast model sends them.
    private func startBenchReply() {
        let task = Task { [weak self] in
            let text = (1...12).map(PerformanceBench.answer).joined(separator: "\n\n")
            var rest = Substring(text)
            while !rest.isEmpty {
                do { try await Task.sleep(for: .milliseconds(40)) } catch { return }
                guard let self, !Task.isCancelled else { return }
                self.emit(String(rest.prefix(12))); rest = rest.dropFirst(12)
            }
            guard let self, !Task.isCancelled else { return }
            self.client?.urlProtocol(self, didLoad: Data("data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n".utf8))
            self.client?.urlProtocolDidFinishLoading(self)
        }
        workLock.lock()
        if stopped { task.cancel() } else { streamTask = task }
        workLock.unlock()
    }

    private func startStreamingReply() {
        let task = Task { [weak self] in
            guard let self else { return }
            let initial = (1...40).map { "流式段落 \($0)：这段内容用于验证手动上滑后，持续生成的新内容不会改变阅读位置。" }.joined(separator: "\n\n")
            self.emit(initial)
            for index in 41...180 {
                do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
                guard !Task.isCancelled else { return }
                self.emit("\n\n流式段落 \(index)：持续生成时，用户应当可以自由阅读上方的内容。")
            }
            guard !Task.isCancelled else { return }
            self.client?.urlProtocol(self, didLoad: Data("data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n".utf8))
            self.client?.urlProtocolDidFinishLoading(self)
        }
        workLock.lock()
        if stopped { task.cancel() } else { streamTask = task }
        workLock.unlock()
    }

    private func emit(_ text: String) {
        let payload: [String: Any] = ["choices": [["delta": ["content": text]]]]
        let json = try! JSONSerialization.data(withJSONObject: payload)
        var data = Data("data: ".utf8); data.append(json); data.append(Data("\n\n".utf8))
        client?.urlProtocol(self, didLoad: data)
    }

    override func stopLoading() {
        workLock.lock()
        stopped = true
        let task = streamTask; streamTask = nil
        workLock.unlock()
        task?.cancel()
    }
}

/// Made-up conversations for the App Store pictures, in the language of the simulator.
enum StoreSamples {
    struct Chat { let title, question, answer: String }

    static var chats: [Chat] {
        let language = Locale.preferredLanguages.first ?? "en"
        if language.hasPrefix("zh-Hant") || language.hasPrefix("zh-TW") || language.hasPrefix("zh-HK") { return traditional }
        return language.hasPrefix("zh") ? simplified : english
    }

    private static func fill(_ titles: [String], question: String, answer: String) -> [Chat] {
        titles.map { Chat(title: $0, question: question, answer: answer) }
    }

    private static let simplified = [Chat(title: "周末的京都行程", question: "周六到京都，只有两天，想慢慢逛，帮我安排一下。", answer: """
        两天适合只走两个区域，把时间留给散步和吃饭。

        **周六 · 东山**
        - 上午：清水寺，八点前到人最少
        - 中午：二年坂附近吃荞麦面
        - 傍晚：沿鸭川走到祇园

        **周日 · 岚山**
        - 上午：竹林小径和天龙寺
        - 下午：渡月桥边喝咖啡，再坐岚电回市区

        要不要我按你住的地方，把路线和车次排出来？
        """)] + fill(["给新同事的欢迎邮件", "番茄牛腩怎么炖更软", "读书笔记：城市与记忆", "十分钟晨间拉伸", "把这段话改得更简洁", "孩子问：天为什么是蓝的", "租房合同要看哪几条"],
                    question: "帮我想一想。", answer: "好的，我们从最重要的部分开始。")

    private static let traditional = [Chat(title: "週末的京都行程", question: "週六到京都，只有兩天，想慢慢逛，幫我安排一下。", answer: """
        兩天適合只走兩個區域，把時間留給散步和吃飯。

        **週六 · 東山**
        - 上午：清水寺，八點前到人最少
        - 中午：二年坂附近吃蕎麥麵
        - 傍晚：沿鴨川走到祇園

        **週日 · 嵐山**
        - 上午：竹林小徑和天龍寺
        - 下午：渡月橋邊喝咖啡，再搭嵐電回市區

        要不要我按你住的地方，把路線和車次排出來？
        """)] + fill(["給新同事的歡迎信", "番茄牛腩怎麼燉更軟", "讀書筆記：城市與記憶", "十分鐘晨間伸展", "把這段話改得更簡潔", "孩子問：天為什麼是藍的", "租屋合約要看哪幾條"],
                    question: "幫我想一想。", answer: "好的，我們從最重要的部分開始。")

    private static let english = [Chat(title: "A weekend in Kyoto", question: "I get to Kyoto on Saturday and have two days. I’d like to take it slow. Can you plan it?", answer: """
        Two days suit two neighborhoods, with time left to walk and eat.

        **Saturday · Higashiyama**
        - Morning: Kiyomizu-dera, quietest before eight
        - Lunch: soba near Ninenzaka
        - Evening: along the Kamo River to Gion

        **Sunday · Arashiyama**
        - Morning: the bamboo grove and Tenryu-ji
        - Afternoon: coffee by the bridge, then the Randen tram back

        Shall I add routes and train times from where you’re staying?
        """)] + fill(["Welcome note for a new teammate", "Making beef stew more tender", "Reading notes: Cities and Memory", "Ten-minute morning stretch", "Make this paragraph shorter", "Why is the sky blue?", "What to check in a lease"],
                    question: "Help me think this through.", answer: "Sure. Let’s start with what matters most.")
}

@main
struct InteractionApp: App {
    @StateObject private var model: AppModel
    private let store: ConversationStore
    // One value: a new closure with every update would have the whole page checked again, which the real app does not do.
    private static let recorderFactory = MobileRecorderFactory(make: {
        if CommandLine.arguments.contains("--voice-fixture") { return InteractionAudioRecorder() }
        return MobileAudioRecorder()
    })
    @State private var ready = false
    @State private var mediaPrepared = false
    @State private var feedbackPrepared = false
    @State private var readingPrepared = false
    @State private var readingConversationID: UUID?

    init() {
        ShownLanguage.putFirst(AppLanguage.system.localeIdentifier)
        // Existing sidebar tests open history themselves; --docked-history-default exercises the shipping default.
        UserDefaults.standard.set(!CommandLine.arguments.contains("--docked-history-default"),
                                  forKey: "covey.dockedHistoryCollapsed")
        let persistentLanguage = CommandLine.arguments.contains("--persistent-language-fixture")
        let suite = persistentLanguage ? "com.cogniticteam.tora.interactionhost.language" : UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        if CommandLine.arguments.contains("--reset-language-fixture") { defaults.removePersistentDomain(forName: suite) }
        let preferences = ChatPreferences(defaults: defaults)
        if !persistentLanguage || CommandLine.arguments.contains("--reset-language-fixture") { preferences.language = .simplifiedChinese }
        if let index = CommandLine.arguments.firstIndex(of: "--ui-language"), CommandLine.arguments.count > index + 1 {
            preferences.language = AppLanguage(rawValue: CommandLine.arguments[index + 1]) ?? .system
        }
        // The app asks about its region only at Covey's own address. Requests still end in InteractionHTTP.
        preferences.serviceURL = CommandLine.arguments.contains("--region-closed-fixture") ? CoveyServiceEdition.defaultOrigin : "https://layout.fixture.invalid"
        if CommandLine.arguments.contains("--document-draft") || CommandLine.arguments.contains("--files-draft") || CommandLine.arguments.contains("--official-model-fixture") {
            preferences.selectModel(OfficialChatPolicy.selectionID, owner: preferences.serviceURL + "|account:42")
        }
        if CommandLine.arguments.contains("--dark") { preferences.appearance = .dark }
        if CommandLine.arguments.contains("--earlier-ai-consent") {
            preferences.setAIDataConsents(["deepseek.moderation", "deepseek.chat", "deepseek.search", "deepseek.image-search", "deepseek.speech-input", "deepseek.speech-output"],
                                          owner: preferences.serviceURL + "|account:42")
        }
        let persistentLogin = CommandLine.arguments.contains("--persistent-login-fixture")
        let credentials: any CredentialStorage = persistentLogin
            ? KeychainStore(service: "com.cogniticteam.tora.interactionhost.saved-login")
            : InteractionCredentials()
        if persistentLogin, CommandLine.arguments.contains("--reset-saved-login") {
            try! credentials.set(nil, for: "session." + ChatPreferences.scope(preferences.serviceURL))
            try! credentials.set(nil, for: "recent-password-login." + ChatPreferences.scope(preferences.serviceURL))
        }
        if CommandLine.arguments.contains("--recent-welcome-fixture") {
            let recent = RecentPasswordAccount(id: 42, email: "lin@fixture.invalid", displayName: "Lin")
            try! credentials.set(String(decoding: JSONEncoder().encode(recent), as: UTF8.self),
                                 for: "recent-password-login." + ChatPreferences.scope(preferences.serviceURL))
        }
        var customModels = [
            CustomModel(name: "同名模型", model: "fixture-a", baseURL: "https://first.fixture.invalid/v1"),
            CustomModel(name: "同名模型", model: "fixture-b", baseURL: "https://second.fixture.invalid/v1")
        ]
        if CommandLine.arguments.contains("--long-model-list") {
            customModels += (1...30).map { CustomModel(name: "滚动模型 \($0)", model: "scroll-\($0)", baseURL: "https://models.fixture.invalid/v1") }
        }
        if CommandLine.arguments.contains("--brand-models") {
            customModels += [
                CustomModel(name: "Qwen 3 VL", model: "qwen/qwen3-vl", baseURL: "https://brands.fixture.invalid/v1", providerID: "openrouter"),
                CustomModel(name: "Claude Sonnet", model: "claude-sonnet-4", baseURL: "https://brands.fixture.invalid/v1"),
                CustomModel(name: "GPT", model: "gpt-5", baseURL: "https://brands.fixture.invalid/v1")
            ]
        }
        if CommandLine.arguments.contains("--media-supported") || CommandLine.arguments.contains("--media-draft") || CommandLine.arguments.contains("--ink-attach-photo") {
            let media = CustomModel(name: "多模态测试", model: "media-fixture", baseURL: "https://media.fixture.invalid/v1", inputTypes: ["text", "image", "video", "file"])
            customModels.append(media)
            if CommandLine.arguments.contains("--media-draft") || CommandLine.arguments.contains("--ink-attach-photo") { preferences.selectModel(media.id, owner: preferences.serviceURL + "|account:42") }
        }
        if CommandLine.arguments.contains("--store-fixture") {
            customModels = []
            preferences.selectModel(OfficialChatPolicy.selectionID, owner: preferences.serviceURL + "|account:42")
        }
        try! preferences.saveModels(customModels, owner: preferences.serviceURL + "|account:42")
        let session = AuthSession(token: "fixture-not-a-real-token", profile: AccountProfile(id: 42, email: "layout@fixture.invalid", username: "布局测试", banned: false, banReason: nil))
        if !persistentLogin && !CommandLine.arguments.contains("--show-login") {
            try! credentials.set(String(decoding: JSONEncoder().encode(session), as: UTF8.self), for: "session." + ChatPreferences.scope(preferences.serviceURL))
        }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [InteractionHTTP.self]
        let database = try! ConversationStore(url: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString + "/chat.sqlite3"))
        store = database
        let value = AppModel(preferences: preferences, credentials: credentials, client: HTTPClient(session: URLSession(configuration: config)), store: database,
                             uploads: AttachmentStore(root: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString + "/uploads")),
                             regionalRouting: CommandLine.arguments.contains("--mainland-geo-fixture")
                                || CommandLine.arguments.contains("--unavailable-geo-fixture"),
                             aiConsent: CommandLine.arguments.contains("--ai-consent-fixture") ? nil : ApprovedAIConsentFixture())
        // The first-run pages; with --earlier-ai-consent the account comes from a version that knew fewer purposes.
        value.asksForSetup = CommandLine.arguments.contains("--first-run-setup")
        if CommandLine.arguments.contains("--generation-lifecycle-fixture") {
            value.generationLifecycle = IOSGenerationLifecycle()
        }
        _model = StateObject(wrappedValue: value)
    }

    /// `--open settings`, `models` or `subscription`: that page at once.
    @MainActor private func openSheet() async {
        guard let index = CommandLine.arguments.firstIndex(of: "--open"), CommandLine.arguments.count > index + 1 else { return }
        try? await Task.sleep(for: .milliseconds(600))
        model.sheet = AppSheet(rawValue: CommandLine.arguments[index + 1])
    }

    var body: some Scene {
        WindowGroup {
            Group {
                if ready, CommandLine.arguments.contains("--subscription-celebration-fixture") {
                    SubscriptionCelebrationFixture()
                        .environmentObject(model)
                        .task { await model.bootstrap() }
                } else if ready, CommandLine.arguments.contains("--voice-settings-page") {
                    NavigationStack { VoiceSettingsView() }.environmentObject(model).tint(CoveyColor.accent)
                        .task { model.voiceChatEnabled = !CommandLine.arguments.contains("--voice-chat-off"); model.autoPlaysVoice = true }
                } else if ready {
                    RootView().environmentObject(model).tint(CoveyColor.accent)
                        .task { await prepareMedia(); await prepareFeedback(); await prepareReading(); await PerformanceBench.run(model); await showInkReplies(); await showVoiceChat(); await openSheet() }
                        .onChange(of: model.sheet) { _, sheet in
                            if CommandLine.arguments.contains("--feedback-fixture"), !CommandLine.arguments.contains("--feedback-storage"), sheet == .models || sheet == .settings {
                                model.banner = "操作已完成"
                            }
                        }
                }
                else if CommandLine.arguments.contains("--opening-wait") { CoveyColor.paper.overlay { Image("LaunchMark") }.ignoresSafeArea().task { await seed() } }
                else { ProgressView().task { await seed() } }
            }
            .preferredColorScheme(model.appearance == .dark ? .dark : model.appearance == .light ? .light : nil)
            .environment(\.locale, L10n.locale)
            .environment(\.layoutDirection, .leftToRight)
            .environment(\.mobileRecorderFactory, Self.recorderFactory)
        }
    }

    /// `--voice-chat-demo`: a chat held by voice, with voice messages that sound. New ones go through the fixture services.
    @MainActor private func showVoiceChat() async {
        guard CommandLine.arguments.contains("--voice-chat-demo") else { return }
        await model.bootstrap()
        try? await Task.sleep(for: .seconds(1))
        model.voiceChatEnabled = true
        model.autoPlaysVoice = CommandLine.arguments.contains("--voice-chat-auto")
        model.autoShowsVoiceText = CommandLine.arguments.contains("--voice-chat-auto")
        if CommandLine.arguments.contains("--voice-chat-system") { model.speechOutputProvider = .system }
        if CommandLine.arguments.contains("--voice-chat-empty") { await say(); return }
        if CommandLine.arguments.contains("--voice-chat-settings") { model.sheet = .settings; return }
        func spoken(_ role: MessageRole, _ text: String, _ seconds: Double, words: Bool = false, state: VoiceNote.State = .ready) async -> ChatMessage {
            var note = VoiceNote(state: state, showsText: words ? true : nil)
            if state == .ready {
                let tone = (0..<Int(24_000 * seconds)).map { Float(0.2 * sin(Double($0) * 2 * .pi * (role == .user ? 330 : 220) / 24_000)) }
                note.seconds = try? await model.voiceNotes.store.keep(samples: tone, rate: 24_000, id: note.id, owner: model.owner, inMemory: false)
            }
            return ChatMessage(role: role, text: text, voice: note)
        }
        var chat = Conversation(owner: model.owner, title: "周末去哪儿", modelID: model.selectedModel?.id ?? "")
        chat.messages = [
            await spoken(.user, "这个周末想出去走走，有什么推荐吗？", 7),
            await spoken(.assistant, "可以去海边走走，早上人少，光线也好。要是下雨，就去美术馆，看完再找家咖啡馆坐坐。", 12),
            await spoken(.user, "那顺便帮我写个脚本，算一下还有几天到周末。", 5, words: true),
            await spoken(.assistant, "好的，脚本在下面，直接运行就能看到还剩几天。\n\n```python\nfrom datetime import date\nprint((5 - date.today().weekday()) % 7)\n```", 58, words: true),
            await spoken(.user, "好，谢谢。", 1),
            await spoken(.assistant, "不客气，周末玩得开心。", 3, words: CommandLine.arguments.contains("--voice-chat-failed"), state: CommandLine.arguments.contains("--voice-chat-failed") ? .failed : .ready),
        ]
        try? await store.save(chat)
        await model.openConversation(chat.id)
        await say()
    }

    /// `--voice-chat-say`: a second of silence is sent as if it had been held and said, for the answer that follows.
    @MainActor private func say() async {
        guard CommandLine.arguments.contains("--voice-chat-say") else { return }
        try? await Task.sleep(for: .seconds(1))
        guard let context = model.beginVoiceInput(target: .message) else { return }
        let recorder = InteractionAudioRecorder()
        recorder.completed = { model.submitVoiceMessage(wav: $0, seconds: 1, context: context) { _ in "" } }
        await recorder.start(); recorder.stop()
    }

    /// `--reply-ink-demo 短,思考,代码`: asks each in turn in a new conversation, for a recording.
    @MainActor private func showInkReplies() async {
        guard let index = CommandLine.arguments.firstIndex(of: "--reply-ink-demo"), CommandLine.arguments.count > index + 1 else { return }
        await model.bootstrap()
        try? await Task.sleep(for: .seconds(2))
        await model.newConversation()
        if CommandLine.arguments.contains("--temporary-chat-fixture") {
            await model.setTemporaryChat(true)
            try? await Task.sleep(for: .seconds(3))
        }
        for asked in CommandLine.arguments[index + 1].split(separator: ",") {
            try? await Task.sleep(for: .seconds(1))
            if CommandLine.arguments.contains("--ink-attach-photo") {
                // Large enough to search with, for `找同款` and the like.
                let url = FileManager.default.temporaryDirectory.appending(path: "photo.jpg")
                try? UIGraphicsImageRenderer(size: CGSize(width: 1_200, height: 900)).jpegData(withCompressionQuality: 0.8) { context in
                    UIColor.systemTeal.setFill(); context.fill(CGRect(x: 0, y: 0, width: 1_200, height: 900))
                }.write(to: url)
                await model.importAttachment(from: url, context: model.draftInputContext())
                try? FileManager.default.removeItem(at: url)
            }
            model.draft = String(asked)
            model.sendDraft()
            // `--ink-stop-after 1.5`: the stop button, that many seconds after sending.
            if let stop = CommandLine.arguments.firstIndex(of: "--ink-stop-after"), CommandLine.arguments.count > stop + 1, let wait = Double(CommandLine.arguments[stop + 1]) {
                try? await Task.sleep(for: .seconds(wait)); await model.stopReply()
            }
            try? await Task.sleep(for: .seconds(1))
            while model.isGenerating { try? await Task.sleep(for: .milliseconds(100)) }
            try? await Task.sleep(for: .milliseconds(1500))
        }
        print("INK_DEMO_DONE"); fflush(stdout)
    }

    @MainActor private func prepareMedia() async {
        guard CommandLine.arguments.contains("--media-draft") || CommandLine.arguments.contains("--document-draft") || CommandLine.arguments.contains("--files-draft"), !mediaPrepared else { return }
        mediaPrepared = true
        await model.bootstrap()
        // Files of several kinds, with a short, a long and a Latin name.
        if CommandLine.arguments.contains("--files-draft") {
            let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
            try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            for (name, text) in [("notes.txt", String(repeating: "Packing list. ", count: 90)), ("第四季度各地区销售数据汇总（最终版）.csv", "地区,销售额\n华东,120\n华南,98\n"), ("config.json", "{}")] {
                let url = folder.appending(path: name); try? Data(text.utf8).write(to: url)
                await model.importAttachment(from: url, context: model.draftInputContext())
            }
            let url = folder.appending(path: "行程.pdf")
            try? UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 300, height: 300)).writePDF(to: url) { $0.beginPage(); ("Trip" as NSString).draw(at: CGPoint(x: 24, y: 24)) }
            await model.importAttachment(from: url, context: model.draftInputContext())
            try? FileManager.default.removeItem(at: folder)
            return
        }
        if CommandLine.arguments.contains("--document-draft") {
            let url = FileManager.default.temporaryDirectory.appending(path: "解析测试.pdf")
            let renderer = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 300, height: 300))
            try? renderer.writePDF(to: url) { context in
                context.beginPage(); ("Document parsing fixture" as NSString).draw(at: CGPoint(x: 24, y: 24), withAttributes: [.font: UIFont.systemFont(ofSize: 16)])
            }
            await model.importAttachment(from: url, context: model.draftInputContext())
            try? FileManager.default.removeItem(at: url)
            return
        }
        let context = CGContext(data: nil, width: 2, height: 2, bitsPerComponent: 8, bytesPerRow: 8, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.setFillColor(CGColor(gray: 0.7, alpha: 1)); context.fill(CGRect(x: 0, y: 0, width: 2, height: 2))
        let url = FileManager.default.temporaryDirectory.appending(path: "fixture-image.png")
        let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(dest, context.makeImage()!, nil); _ = CGImageDestinationFinalize(dest)
        await model.importAttachment(from: url, context: model.draftInputContext())
        try? FileManager.default.removeItem(at: url)
    }

    @MainActor private func prepareFeedback() async {
        guard CommandLine.arguments.contains("--feedback-fixture"), !feedbackPrepared else { return }
        feedbackPrepared = true
        await model.bootstrap()
        do { try await Task.sleep(for: .milliseconds(900)) } catch { return }
        if CommandLine.arguments.contains("--feedback-storage") { model.storageError = "设备暂时无法保存，请稍后重试。" }
        else { model.banner = "操作已完成" }
    }

    @MainActor private func prepareReading() async {
        if CommandLine.arguments.contains("--claude-models-fixture"), !readingPrepared {
            readingPrepared = true
            await model.bootstrap()
            let levels = ["low", "medium", "high", "xhigh", "max"]
            for (id, name, allowed, plan) in [("claude-haiku-5-5", "Claude Haiku 5.5", true, "pro"), ("claude-sonnet-5-6", "Claude Sonnet 5.6", true, "pro"),
                                              ("claude-opus-5-6", "Claude Opus 5.6", true, "pro"), ("claude-fable-5-2", "Claude Fable 5.2", false, "max5")] {
                model.officialModels.append(ChatModel(id: "official-" + id, name: name, model: id, source: .official, baseURL: nil,
                    efforts: levels, allowed: allowed, inputTypes: ["text", "image"], minimumPlan: plan))
            }
            return
        }
        if CommandLine.arguments.contains("--official-model-fixture"), !readingPrepared {
            readingPrepared = true
            await model.bootstrap()
            model.officialModels.append(ChatModel(id: OfficialChatPolicy.deepSeekProID, name: "DeepSeek V4 Pro",
                model: OfficialChatPolicy.deepSeekProID, source: .official, baseURL: nil, efforts: ["high", "max"], allowed: true))
            return
        }
        guard (CommandLine.arguments.contains("--reasoning-scroll-fixture") || CommandLine.arguments.contains("--image-viewer-fixture") || CommandLine.arguments.contains("--sidebar-reference-fixture") || CommandLine.arguments.contains("--content-fixture")), !readingPrepared, let readingConversationID else { return }
        readingPrepared = true
        await model.bootstrap()
        await model.openConversation(readingConversationID)
    }

    @MainActor
    private func seed() async {
        let owner = "https://layout.fixture.invalid|account:42"
        if CommandLine.arguments.contains("--store-fixture") {
            for (index, chat) in StoreSamples.chats.enumerated() {
                var item = Conversation(owner: owner, title: chat.title, modelID: OfficialChatPolicy.selectionID,
                                        updatedAt: Date().addingTimeInterval(-Double(index * 3600)))
                item.messages = [ChatMessage(role: .user, text: chat.question), ChatMessage(role: .assistant, text: chat.answer)]
                try! await store.save(item)
                if index == 0 || index == 3 { try! await store.setPinned(true, id: item.id, owner: owner) }
            }
            ready = true
            return
        }
        if CommandLine.arguments.contains("--sidebar-reference-fixture") {
            let records = [("问候对话", "哈喽，你好～最近咋样啊？"), ("问候聊天", "你好！又见面啦。想聊点啥？"),
                           ("问候交流", "你好"), ("出发前的问候", "你好，我们明天见。"), ("周末问候", "你好，周末愉快！"),
                           ("问候回复", "你好！今天想聊点什么？"), ("早上好", "你好，我们开始吧。"),
                           ("阅读清单", "读到这里了。"), ("旅行计划", "整理本周行程。")]
            let files = AttachmentStore(root: FileManager.default.temporaryDirectory.appending(path: "uploads"))
            let draw = UIGraphicsImageRenderer(size: CGSize(width: 48, height: 48))
            let thumbnail = draw.pngData { c in UIColor.systemIndigo.setFill(); c.fill(CGRect(x: 0, y: 0, width: 48, height: 48)) }
            let document = Data("出发前检查车次。".utf8)
            for (index, record) in records.enumerated() {
                var item = Conversation(owner: owner, title: record.0, modelID: OfficialChatPolicy.selectionID,
                                        updatedAt: Date().addingTimeInterval(-Double(index * 60)))
                item.messages = [ChatMessage(role: .user, text: "打个招呼"), ChatMessage(role: .assistant, text: record.1)]
                if index == 0 {
                    readingConversationID = item.id
                    for turn in 1...16 {
                        item.messages.append(ChatMessage(role: .user, text: "后来讨论的第 \(turn) 个问题。"))
                        item.messages.append(ChatMessage(role: .assistant, text: "这段后续回复用于验证搜索能回到早先的命中位置。"))
                    }
                }
                if index == 8 {
                    let picture = ChatAttachment(id: UUID(), kind: .image, mimeType: "image/png", name: "行程照片.png", byteCount: thumbnail.count)
                    let file = ChatAttachment(id: UUID(), kind: .file, mimeType: "text/plain", name: "行程清单.txt", byteCount: document.count)
                    try! await files.restore(picture, data: thumbnail, owner: owner)
                    try! await files.restore(file, data: document, owner: owner)
                    item.messages[0].attachments = [picture, file]
                    item.messages[1].citations = [ChatCitation(url: "https://example.com/guide", title: "行程参考网页", startIndex: 0, endIndex: 1)]
                }
                try! await store.save(item)
                if index >= 7 { try! await store.setPinned(true, id: item.id, owner: owner) }
            }
            ready = true
            return
        }
        if CommandLine.arguments.contains("--content-fixture") {
            let files = AttachmentStore(root: FileManager.default.temporaryDirectory.appending(path: "uploads"))
            let photo = UIGraphicsImageRenderer(size: CGSize(width: 160, height: 160)).pngData { c in
                UIColor.systemTeal.setFill(); c.fill(CGRect(x: 0, y: 0, width: 160, height: 160))
                UIColor.white.setFill(); c.cgContext.fillEllipse(in: CGRect(x: 50, y: 50, width: 60, height: 60))
            }
            let note = Data("出发前检查车次。".utf8)
            let picture = ChatAttachment(id: UUID(), kind: .image, mimeType: "image/png", name: "照片.png", byteCount: photo.count)
            let file = ChatAttachment(id: UUID(), kind: .file, mimeType: "text/plain", name: "行程清单.txt", byteCount: note.count)
            try! await files.restore(picture, data: photo, owner: owner)
            try! await files.restore(file, data: note, owner: owner)
            var ask = ChatMessage(role: .user, text: "帮我看看这份行程，再写一个计算天数的小函数。")
            ask.attachments = [picture, file]
            var reply = ChatMessage(role: .assistant, text: """
            ## 行程建议

            第一天先去老城区，**下午两点**之前到车站，路上可以看看[沿途介绍](https://example.com)。

            - 上午：博物馆
            - 下午：`江边步道`

            1. 订票
            2. 确认车次

            > 雨天改走室内路线。

            ```python
            from datetime import date

            def days(start: date, end: date) -> int:
                return (end - start).days + 1
            ```

            | 日期 | 地点 | 交通 |
            |---|---|---|
            | 周六 | 老城区 | 地铁 |
            | 周日 | 江边 | 步行 |
            """, reasoning: "先核对车次，再安排每天的路线。")
            if CommandLine.arguments.contains("--wide-content") {
                reply.text = reply.text.replacingOccurrences(of: "return (end - start).days + 1", with: "return (end - start).days + 1  # both the first and the last day of the trip count as days, also when the train leaves late in the evening and arrives on the next morning")
            }
            reply.citations = [ChatCitation(url: "https://example.com/guide", title: "行程参考网页", startIndex: 0, endIndex: 1)]
            let item = Conversation(owner: owner, title: "周末行程安排", modelID: OfficialChatPolicy.selectionID, messages: [ask, reply])
            readingConversationID = item.id
            try! await store.save(item)
            ready = true
            return
        }
        if CommandLine.arguments.contains("--sidebar-pins-fixture") {
            let titles = ["整理会议记录", "写一封感谢信", "周末去哪里玩", "解释光合作用", "翻译菜单", "学做番茄汤", "选一台相机", "润色个人简介", "准备面试问题", "每周运动计划", "读书笔记", "装修预算表"]
            for (index, title) in titles.enumerated() {
                let item = Conversation(owner: owner, title: title, modelID: OfficialChatPolicy.selectionID, updatedAt: Date().addingTimeInterval(-Double(index * 60)),
                                        messages: [ChatMessage(role: .user, text: title), ChatMessage(role: .assistant, text: "好的。")])
                try! await store.save(item)
                if index < 3 { try! await store.setPinned(true, id: item.id, owner: owner) }
            }
            ready = true
            return
        }
        for i in 0..<(CommandLine.arguments.contains("--empty-history") ? 0 : 24) {
            var conversation = Conversation(owner: owner, title: "布局测试对话 \(i + 1)", modelID: OfficialChatPolicy.selectionID,
                updatedAt: Date().addingTimeInterval(Double(-i * 60)),
                messages: [ChatMessage(role: .user, text: "如何让展开态聊天更舒适？"),
                           ChatMessage(role: .assistant, text: "正文与输入区保持合理宽度，历史记录使用独立侧栏。\n\n- 支持双栏与窄窗口\n- 保留原生系统状态\n- 可以在大范围内拖动侧栏")])
            if i == 0, CommandLine.arguments.contains("--reasoning-scroll-fixture") {
                let earlier = (1...(CommandLine.arguments.contains("--very-long-chat-fixture") ? 350 : 70)).map { "较早的回复 \($0)：这是一段用于检查滚动与阅读位置的对话内容。" }.joined(separator: "\n\n")
                let reasoning = (1...50).map { "分析步骤 \($0)：展开过程应当保持当前阅读位置，让用户自行阅读各项细节。" }.joined(separator: "\n\n")
                conversation.messages = [ChatMessage(role: .user, text: "较早的问题"), ChatMessage(role: .assistant, text: earlier),
                                         ChatMessage(role: .user, text: "请检查最后这个问题"), ChatMessage(role: .assistant, text: "最后一条已完成回答。", reasoning: reasoning,
                                             citations: CommandLine.arguments.contains("--compact-reply-fixture") ? [ChatCitation(url: "https://example.com/reference", title: "参考资料", startIndex: 0, endIndex: 1)] : nil)]
                readingConversationID = conversation.id
            }
            if i == 0, CommandLine.arguments.contains("--image-viewer-fixture") {
                let images = GeneratedImageStore()
                var messages: [ChatMessage] = []
                for index in 0..<2 {
                    let renderer = UIGraphicsImageRenderer(size: CGSize(width: 720, height: 480))
                    let image = renderer.image { context in
                        (index == 0 ? UIColor.systemIndigo : UIColor.systemOrange).setFill()
                        context.fill(CGRect(x: 0, y: 0, width: 720, height: 480))
                        UIColor.white.withAlphaComponent(0.25).setFill()
                        context.cgContext.fillEllipse(in: CGRect(x: 150, y: 80, width: 320, height: 320))
                        ("Covey \(index + 1)" as NSString).draw(at: CGPoint(x: 250, y: 210), withAttributes: [.font: UIFont.systemFont(ofSize: 42, weight: .semibold), .foregroundColor: UIColor.white])
                    }
                    let id = try! await images.importData(image.jpegData(compressionQuality: 0.9)!, owner: owner)
                    messages.append(ChatMessage(role: .assistant, text: "图片 \(index + 1)", imageID: id, imageGeneration: true))
                }
                conversation.messages = messages
                readingConversationID = conversation.id
            }
            if i == 0, PerformanceBench.isRequested { conversation.messages = PerformanceBench.messages() }
            try! await store.save(conversation)
        }
        ready = true
    }
}

private struct SubscriptionCelebrationFixture: View {
    @EnvironmentObject private var model: AppModel
    @State private var showsOffers = false
    @State private var opened = false

    var body: some View {
        NavigationStack {
            SubscriptionQuotaView()
                .navigationDestination(isPresented: $showsOffers) {
                    SubscriptionOffersView(currentPlanID: CommandLine.arguments.firstIndex(of: "--offers-current-plan")
                                                .flatMap { CommandLine.arguments.indices.contains($0 + 1) ? CommandLine.arguments[$0 + 1] : nil },
                                           playsCelebrationEffects: !CommandLine.arguments.contains("--subscription-celebration-reduced"))
                        .toolbar {
                            if model.canUseAccount, !CommandLine.arguments.contains("--offers-current-plan") {
                                ToolbarItem(placement: .topBarTrailing) {
                                    Button("预览") {
                                        NotificationCenter.default.post(name: AppStoreSubscriptions.activated,
                                            object: SubscriptionActivation(id: 1, owner: model.owner, planName: "Pro"))
                                    }
                                    .accessibilityIdentifier("subscription-celebration-preview")
                                }
                            }
                        }
                }
                .onAppear {
                    if !opened { opened = true; showsOffers = true }
                }
        }
    }
}

/// Stand-in for the image service with real waiting times. Its pictures are drawn here and say so: they are test
/// patterns, never a model's work.
final class ImageServiceFixture: @unchecked Sendable {
    static let shared = ImageServiceFixture()
    private let lock = NSLock()
    private var jobs: [String: (started: Date, body: [String: Any], cancelled: Bool)] = [:]
    private var count = 0
    private var arguments: [String] { CommandLine.arguments }
    private var marked = true
    /// The text of the server's own mock, so the alert is seen at its real length.
    private let notice: [String: String] = switch L10n.language.localeIdentifier.prefix(2) == "en" ? "en" : L10n.language.localeIdentifier.contains("Hans") ? "zh" : "hant" {
    case "en": ["version": "2026-12-24", "language": "en", "title": "Remove the AI-generated watermark?", "body": "AI-generated images that you save, share or copy from this account will no longer show the “AI-generated” watermark. It still appears in the app, and the AI label in the file information stays.\n\nYou understand and agree that when you publish or distribute these images, you must declare them as AI-generated as the law requires and use the labelling feature of the platform you publish on. You are responsible if you do not.\n\nCovey records this confirmation and the images provided without a watermark, as the law requires us to keep such logs."]
    case "zh": ["version": "2026-12-24", "language": "zh", "title": "确认去除 AI 生成水印", "body": "此账号保存、分享和复制的 AI 生成图片将不再带“AI 生成”水印，App 内仍会显示。文件信息中的 AI 生成标识会保留。\n\n你理解并同意：公开发布或传播这些图片时，应依法主动声明内容由 AI 生成，并使用发布平台的标识功能；未按要求声明或标识的责任由你承担。\n\nCovey 会记录这次确认，以及之后提供的无水印图片，用于履行法定的日志留存义务。"]
    default: ["version": "2026-12-24", "language": "hant", "title": "確認移除 AI 生成浮水印", "body": "此帳號儲存、分享和複製的 AI 生成圖片將不再帶有「AI 生成」浮水印，App 內仍會顯示。檔案資訊中的 AI 生成標示會保留。\n\n你理解並同意：公開發布或傳播這些圖片時，應依法主動聲明內容由 AI 生成，並使用發布平台的標示功能；未依要求聲明或標示的責任由你承擔。\n\nCovey 會記錄這次確認，以及之後提供的無浮水印圖片，以履行法定的日誌保存義務。"]
    }
    private let wait = CommandLine.arguments.lastIndex(of: "--image-wait").flatMap { CommandLine.arguments.indices.contains($0 + 1) ? Double(CommandLine.arguments[$0 + 1]) : nil } ?? 6

    private static func model(_ id: String, _ name: String, _ tagline: String, _ sizes: [(String, Bool, Double)]) -> [String: Any] {
        ["id": id, "name": name, "tagline": tagline, "allowed": true, "provider": ["id": "volcengine", "name": "火山引擎（豆包）"],
         "capabilities": ["textToImage": true, "imageToImage": true, "edit": true, "maxInputImages": 10, "regionBox": true, "regionPoint": true, "pixelMask": false, "partialImages": false],
         "aspectRatios": ["auto", "1:1", "4:3", "3:4", "16:9", "9:16"],
         "resolutions": sizes.map { ["id": $0.0, "default": $0.1, "usage": ["multiple": $0.2]] as [String: Any] }]
    }

    func answer(_ call: URLProtocol, path: String, body: [String: Any]) {
        let parts = path.split(separator: "/").map(String.init)
        switch (parts.first, parts.count) {
        case ("capabilities", _) where !arguments.contains("--images-fixture"): send(call, ["code": "image_service_disabled"], status: 503)
        case ("capabilities", _):
            send(call, ["version": 1, "enabled": true, "defaultModel": "flash", "transit": [["id": "cloudflare", "name": "Cloudflare"]], "models": [
                Self.model("flash", "Seedream 5.0 Flash", "速度快，用量低", [("1K", false, 1), ("2K", true, 1)]),
                Self.model("pro", "Seedream 5.0 Pro", "画质更高，用量更多", [("1.5K", true, 2.5), ("2K", false, 5)])]])
        // Test patterns in place of samples, to look at the layout only.
        case ("templates", _) where arguments.contains("--template-samples"):
            let catalog = ImageTemplateCatalog.builtIn
            send(call, ["version": 1, "categories": catalog.categories.map { ["id": $0.id, "title": $0.title] },
                        "templates": catalog.templates.map { ["id": $0.id, "category": $0.category, "title": $0.title, "prompt": $0.prompt, "aspectRatio": $0.aspectRatio ?? "auto",
                            "needsPhoto": $0.wantsPhoto, "thumb": "https://samples.fixture.invalid/tochat/images/v1/images/\($0.id)/content", "image": "https://samples.fixture.invalid/tochat/images/v1/images/\($0.id)/content"] as [String: Any] }])
        case ("templates", _): send(call, ["code": "not_found"], status: 404)
        case ("uploads", _): send(call, ["id": "img_upload\(next())", "kind": "upload", "width": 800, "height": 1200], status: 201)
        // How the service answers when the allowance is used up, and no answer at all without a network.
        case ("jobs", 1) where arguments.contains("--images-exhausted"): send(call, ["code": "model_pool_exhausted", "detail": "", "retryable": false], status: 429)
        case ("jobs", 1) where arguments.contains("--images-offline"): call.client?.urlProtocol(call, didFailWithError: URLError(.notConnectedToInternet))
        case ("jobs", 1): lock.withLock { count += 1; jobs["job_\(count)"] = (Date(), body, false) }; send(call, job("job_\(count)"), status: 202)
        case ("jobs", 2): send(call, job(parts[1]))
        case ("jobs", _) where parts[2] == "retry":
            let old = lock.withLock { jobs[parts[1]]?.body ?? [:] }
            lock.withLock { count += 1; jobs["job_\(count)"] = (Date(), old, false) }; send(call, job("job_\(count)"), status: 202)
        case ("jobs", _) where parts[2] == "cancel": lock.withLock { jobs[parts[1]]?.cancelled = true }; send(call, job(parts[1]))
        case ("jobs", _): stream(call, parts[1])
        // Like the service, hidden from a version that does not say it has the setting.
        case ("watermark", _) where arguments.contains("--watermark") && call.request.value(forHTTPHeaderField: "x-covey-image-watermark") == "1":
            if call.request.httpMethod == "PUT" {
                if arguments.contains("--watermark-fails") { return send(call, ["code": "internal"], status: 503) }
                if body["visible"] as? Bool == false, body["noticeVersion"] as? String != notice["version"] { return send(call, ["code": "watermark_confirmation_required"], status: 409) }
                lock.withLock { marked = body["visible"] as? Bool ?? true }
            }
            send(call, ["visible": lock.withLock { marked }, "confirmedAt": NSNull(), "notice": notice])
        case ("images", 3) where parts[2] == "download":
            let data = picture(parts[1]) ?? Self.pattern(parts[1])
            let header = ["Content-Type": "image/jpeg", "x-covey-visible-label": lock.withLock { marked } || arguments.contains("--old-pictures") ? "1" : "0"]
            call.client?.urlProtocol(call, didReceive: HTTPURLResponse(url: call.request.url!, statusCode: 200, httpVersion: nil, headerFields: header)!, cacheStoragePolicy: .notAllowed)
            call.client?.urlProtocol(call, didLoad: data); call.client?.urlProtocolDidFinishLoading(call)
        case ("images", 1): send(call, ["images": [], "nextCursor": "more"])
        case ("images", 3):
            let data = picture(parts[1]) ?? Self.pattern(parts[1])
            call.client?.urlProtocol(call, didReceive: HTTPURLResponse(url: call.request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "image/jpeg"])!, cacheStoragePolicy: .notAllowed)
            call.client?.urlProtocol(call, didLoad: data); call.client?.urlProtocolDidFinishLoading(call)
        case ("images", _): send(call, [:], status: 204)
        default: send(call, ["code": "not_found"], status: 404)
        }
    }

    private func next() -> Int { lock.withLock { count += 1; return count } }

    /// `--picture-folder NAME`: really generated pictures, copied into this folder of the app's own data beforehand, for screenshots people are shown. Named after the
    /// template (`film-look.jpg`) or the job (`job_1.jpg`). They are not part of the repository.
    private let folder = CommandLine.arguments.firstIndex(of: "--picture-folder").flatMap { CommandLine.arguments.indices.contains($0 + 1) ? URL.homeDirectory.appending(path: CommandLine.arguments[$0 + 1]) : nil }
    private func picture(_ id: String) -> Data? {
        folder.flatMap { try? Data(contentsOf: $0.appendingPathComponent(id.replacingOccurrences(of: "img_", with: "") + ".jpg")) }
    }

    private func job(_ id: String) -> [String: Any] {
        guard let entry = lock.withLock({ jobs[id] }) else { return ["id": id, "state": "failed", "seq": 9, "error": ["code": "not_found", "retryable": false]] }
        let age = Date().timeIntervalSince(entry.started), inputs = entry.body["inputs"] as? [[String: Any]] ?? []
        let base = inputs.first { $0["role"] as? String == "base" }?["imageId"] as? String
        var state = age < 0.8 ? "preparing" : age < 1.8 ? "queued" : age < wait ? (inputs.isEmpty ? "generating" : "editing") : age < wait + 0.6 ? "finalizing" : "completed"
        if entry.cancelled { state = "cancelled" }
        if state == "completed", arguments.contains("--image-fails") { state = "failed" }
        let sequence = ["preparing": 1, "queued": 2, "generating": 3, "editing": 3, "finalizing": 4][state] ?? 5
        var value: [String: Any] = ["id": id, "state": state, "seq": sequence, "model": entry.body["model"] ?? "flash", "prompt": entry.body["prompt"] ?? "", "inputs": inputs,
                                    "cancellable": sequence < 4, "refundOnCancel": sequence < 3, "allowance": state == "completed" ? "charged" : state == "failed" ? "refunded" : state == "cancelled" ? (age < 1.8 ? "refunded" : "charged") : "none", "images": []]
        if state == "failed" { value["error"] = ["code": "provider_timeout", "retryable": true] }
        if state == "completed" {
            var image: [String: Any] = ["id": "img_" + id, "kind": "generated", "width": folder == nil ? 800 : 1776, "height": folder == nil ? 1200 : 2368, "aiGenerated": true, "prompt": entry.body["prompt"] ?? "",
                                        "model": entry.body["model"] ?? "flash", "createdAt": Date().timeIntervalSince1970 * 1000, "depth": base == nil ? 0 : 1]
            if let base { image["parentId"] = base }
            value["images"] = [image]
        }
        return value
    }

    private func send(_ call: URLProtocol, _ value: [String: Any], status: Int = 200) {
        call.client?.urlProtocol(call, didReceive: HTTPURLResponse(url: call.request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
        call.client?.urlProtocol(call, didLoad: try! JSONSerialization.data(withJSONObject: value)); call.client?.urlProtocolDidFinishLoading(call)
    }

    private func stream(_ call: URLProtocol, _ id: String) {
        call.client?.urlProtocol(call, didReceive: HTTPURLResponse(url: call.request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "text/event-stream"])!, cacheStoragePolicy: .notAllowed)
        Task {
            var last = 0
            while last < 5 {
                let value = job(id), sequence = value["seq"] as? Int ?? 5
                if sequence != last {
                    last = sequence
                    let text = String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self)
                    call.client?.urlProtocol(call, didLoad: Data("event: job.updated\ndata: \(text)\n\n".utf8))
                }
                try await Task.sleep(for: .milliseconds(100))
            }
            call.client?.urlProtocolDidFinishLoading(call)
        }
    }

    /// A color ramp with a grid and the words TEST PATTERN.
    static func pattern(_ id: String) -> Data {
        let size = CGSize(width: 800, height: 1200), hue = CGFloat(abs(id.unicodeScalars.reduce(7) { ($0 &* 31 &+ Int($1.value)) % 360 })) / 360
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.9) { context in
            for row in 0..<12 {
                for column in 0..<8 {
                    UIColor(hue: hue, saturation: 0.18 + CGFloat(row) * 0.04, brightness: 0.96 - CGFloat(column) * 0.05, alpha: 1).setFill()
                    context.fill(CGRect(x: column * 100, y: row * 100, width: 100, height: 100))
                }
            }
            ("TEST PATTERN\n" + id as NSString).draw(in: CGRect(x: 60, y: 540, width: 680, height: 140), withAttributes: [.font: UIFont.monospacedSystemFont(ofSize: 52, weight: .medium), .foregroundColor: UIColor.black.withAlphaComponent(0.6)])
        }
    }
}
