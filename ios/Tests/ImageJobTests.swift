import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
import XCTest
@testable import CoveyChatCore

/// Jobs against a stand-in for the image service. No real model is involved anywhere here.
@MainActor
final class ImageJobTests: XCTestCase {
    private var directories: [URL] = []
    override func tearDownWithError() throws { for url in directories { try FileManager.default.removeItem(at: url) }; directories = [] }

    private static let picture: Data = {
        let context = CGContext(data: nil, width: 8, height: 12, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        let data = NSMutableData(), target = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(target, context.makeImage()!, nil); CGImageDestinationFinalize(target)
        return data as Data
    }()
    private static func image(_ status: Int = 200) -> HTTPFixture { HTTPFixture(status: status, headers: ["Content-Type": "image/jpeg"], chunks: [picture]) }
    private static func text(_ value: [String: Any]) throws -> String { String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self) }
    private static func events(_ jobs: [[String: Any]]) throws -> HTTPFixture { .stream(try jobs.map(text)) }

    private func run(_ task: ImageTask, states: @escaping (ImageTask) -> Void = { _ in }) throws -> ImageJobRun {
        let directory = try fixtureTemporaryDirectory(); directories.append(directory)
        let service = ImageService(client: TestURLProtocol.client(), origin: fixtureServiceURL, token: fixtureSessionToken)
        return ImageJobRun(task, service: service, owner: "me", cache: ImageFileCache(root: directory),
                           picture: { _ in .init(data: Self.picture, type: "image/jpeg") }, pause: { _ in await Task.yield() }, changed: states)
    }

    func testAnEditUploadsThenFollowsAndDownloads() async throws {
        TestURLProtocol.install { request in
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer " + fixtureSessionToken)
            switch request.url!.path {
            case "/tochat/images/v1/uploads":
                XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "image/jpeg")
                XCTAssertEqual(request.url?.query, "messageId=question")
                return try .json(["id": "img_up", "kind": "upload"], status: 201)
            case "/tochat/images/v1/jobs":
                let body = try fixtureRequestBody(request)
                XCTAssertEqual((body["inputs"] as? [[String: Any]])?.first?["imageId"] as? String, "img_up")
                XCTAssertEqual((body["inputs"] as? [[String: Any]])?.first?["role"] as? String, "base")
                return try .json(imageJobFixture("preparing", seq: 1), status: 202)
            case "/tochat/images/v1/jobs/job_1/events":
                return try Self.events([imageJobFixture("queued", seq: 2), imageJobFixture("editing", seq: 3), imageJobFixture("finalizing", seq: 4), imageJobFixture("completed", seq: 5)])
            case "/tochat/images/v1/images/img_result/content":
                XCTAssertEqual(request.url?.query, "variant=preview")
                return Self.image()
            default: throw URLError(.unsupportedURL)
            }
        }
        var phases: [ImageTaskPhase] = []
        let run = try run(ImageTask(request: ImageJobRequest(model: "flash", prompt: "改成黄昏"), uploads: [.init(attachment: UUID(), role: .base, message: "question")])) {
            if phases.last != $0.phase { phases.append($0.phase) }
        }
        await run.run()
        XCTAssertEqual(phases, [.preparing, .queued, .generating, .finalizing, .completed])
        XCTAssertEqual(run.task.result?.id, "img_result")
    }

    func testALostAnswerIsAskedForAgainWithTheSameKey() async throws {
        var attempts = 0
        TestURLProtocol.install { request in
            switch request.url!.path {
            case "/tochat/images/v1/jobs":
                attempts += 1
                if attempts < 3 { throw URLError(.networkConnectionLost) }
                return try .json(imageJobFixture("completed", seq: 5))
            default: return Self.image()
            }
        }
        let run = try run(ImageTask(request: ImageJobRequest(prompt: "一只猫")))
        await run.run()
        XCTAssertEqual(run.task.phase, .completed)
        let keys = TestURLProtocol.requests.filter { $0.url?.path == "/tochat/images/v1/jobs" }.map { $0.value(forHTTPHeaderField: "Idempotency-Key") }
        XCTAssertEqual(keys, Array(repeating: run.task.key, count: 3))
    }

    func testADroppedStreamReconnectsThenAsksInstead() async throws {
        var streams = 0, polls = 0, lost = false
        TestURLProtocol.install { request in
            switch request.url!.path {
            case "/tochat/images/v1/jobs": return try .json(imageJobFixture("generating", seq: 1), status: 202)
            case "/tochat/images/v1/jobs/job_1/events": streams += 1; throw URLError(.networkConnectionLost)
            case "/tochat/images/v1/jobs/job_1": polls += 1; return try .json(imageJobFixture(polls < 2 ? "generating" : "completed", seq: polls < 2 ? 1 : 2))
            default: return Self.image()
            }
        }
        let run = try run(ImageTask(request: ImageJobRequest(prompt: "一只猫"))) { if $0.isReconnecting { lost = true; XCTAssertEqual($0.phase, .generating) } }
        await run.run()
        XCTAssertEqual(streams, 3); XCTAssertEqual(polls, 2); XCTAssertTrue(lost)
        XCTAssertEqual(run.task.phase, .completed); XCTAssertFalse(run.task.isReconnecting)
    }

    func testARefusedRequestFailsAtOnceWithItsReason() async throws {
        TestURLProtocol.install { _ in try .json(["code": "model_pool_exhausted", "detail": "5 小时额度不足", "retryable": false], status: 429) }
        let run = try run(ImageTask(request: ImageJobRequest(prompt: "一只猫")))
        await run.run()
        XCTAssertEqual(TestURLProtocol.requests.filter { $0.url?.path == "/tochat/images/v1/jobs" }.count, 1)
        XCTAssertEqual(run.task.failure, ImageTaskFailure(code: "model_pool_exhausted", detail: "5 小时额度不足", canRetry: false))
        let text = AppErrorText(image: try XCTUnwrap(run.task.failure))
        XCTAssertEqual(text.title, "额度不足"); XCTAssertEqual(text.message, "5 小时额度不足"); XCTAssertTrue(text.offersPlans)
    }

    func testADownloadThatFailsIsRepeatedBecauseThePictureExists() async throws {
        var downloads = 0
        TestURLProtocol.install { request in
            if request.url!.path == "/tochat/images/v1/jobs" { return try .json(imageJobFixture("completed", seq: 1)) }
            downloads += 1
            return downloads < 6 ? HTTPFixture(status: 503, chunks: []) : Self.image()
        }
        let run = try run(ImageTask(request: ImageJobRequest(prompt: "一只猫")))
        await run.run()
        XCTAssertEqual(downloads, 6); XCTAssertEqual(run.task.phase, .completed)
    }

    func testStoppingAsksTheServer() async throws {
        TestURLProtocol.install { request in
            switch request.url!.path {
            case "/tochat/images/v1/jobs": return try .json(imageJobFixture("generating", seq: 1), status: 202)
            case "/tochat/images/v1/jobs/job_1/cancel": return try .json(imageJobFixture("cancelled", seq: 2))
            case "/tochat/images/v1/jobs/job_1/events":
                return HTTPFixture(headers: ["Content-Type": "text/event-stream"], chunks: Array(repeating: Data(": ping\n\n".utf8), count: 400), delayNanoseconds: 5_000_000)
            default: throw URLError(.unsupportedURL)
            }
        }
        let run = try run(ImageTask(request: ImageJobRequest(prompt: "一只猫")))
        let work = Task { await run.run() }
        try await fixtureWaitUntil { run.task.phase == .generating }
        run.cancel()
        XCTAssertTrue(run.task.isCancelling)
        try await fixtureWaitUntil { run.task.phase == .cancelled }
        await work.value
    }

    // MARK: In a conversation

    /// Remembers what was agreed to, and starts with nothing.
    private final class Consents: AIDataConsentStorage, @unchecked Sendable {
        var given: Set<String> = []
        func aiDataConsents(owner: String) -> Set<String> { given }
        func setAIDataConsents(_ consents: Set<String>, owner: String) { given = consents }
    }

    func testEveryCompanyIsNamedBeforeAnythingIsSentAndANewOneIsAskedAbout() async throws {
        let consents = Consents()
        let model = try await model(consent: consents) { request in
            if let known = try Self.service(request) { return known }
            if request.url!.path == "/tochat/images/v1/jobs" { return try .json(imageJobFixture("completed", seq: 1)) }
            throw URLError(.unsupportedURL)
        }
        let sending = Task { await model.submitImage(ImageSubmission(prompt: "一只猫"), inNewConversation: true) }
        try await fixtureWaitUntil { model.aiDataDisclosure != nil }
        XCTAssertEqual(model.aiDataDisclosure?.providers.map(\.title), ["火山引擎（豆包）", "Cloudflare"])
        XCTAssertFalse(TestURLProtocol.requests.contains { $0.url?.path == "/tochat/images/v1/jobs" })
        model.resolveAIDataDisclosure(try XCTUnwrap(model.aiDataDisclosure?.id), allowed: true)
        let accepted = await sending.value
        XCTAssertTrue(accepted); XCTAssertTrue(model.hasImageConsent)
        try await fixtureWaitUntil { model.openImageTask == nil }
        consents.given.remove("images.carrier.cloudflare")
        XCTAssertFalse(model.hasImageConsent, "a company that is new here has not been agreed to")
    }

    private func model(consent: any AIDataConsentStorage = ApprovedAIConsentFixture(), upstream: @escaping (URLRequest) throws -> HTTPFixture) async throws -> AppModel {
        let directory = try fixtureTemporaryDirectory(); directories.append(directory)
        let preferences = ChatPreferences(defaults: MemoryDefaults()); preferences.serviceURL = fixtureServiceURL.absoluteString
        TestURLProtocol.installAccountResponses(upstream: upstream)
        let model = AppModel(preferences: preferences, credentials: MemoryCredentials(), client: TestURLProtocol.client(),
                             databaseURL: directory.appending(path: "chat.sqlite3"), images: GeneratedImageStore(root: directory.appending(path: "images")),
                             uploads: AttachmentStore(root: directory.appending(path: "uploads")), imageFiles: ImageFileCache(root: directory.appending(path: "cache")),
                             aiConsent: consent)
        await model.bootstrap()
        try await model.acceptSession(AuthSession(token: fixtureSessionToken, profile: fixtureProfile()), from: fixtureServiceURL)
        await model.refreshImageCapabilities()
        return model
    }

    private static func service(_ request: URLRequest, capabilities: Bool = true) throws -> HTTPFixture? {
        switch request.url!.path {
        case "/tochat/images/v1/capabilities":
            guard capabilities else { return try .json(["code": "gone"], status: 410) }
            return try .json(["enabled": true, "defaultModel": "flash", "models": [["id": "pro", "name": "Seedream 5.0 Pro", "allowed": false, "provider": ["id": "volcengine", "name": "火山引擎（豆包）"], "minimumPlan": "plus"], ["id": "flash", "name": "Seedream 5.0 Flash", "allowed": true, "provider": ["id": "volcengine", "name": "火山引擎（豆包）"],
                "capabilities": ["edit": true, "imageToImage": true, "maxInputImages": 10], "aspectRatios": ["1:1"]]], "transit": [["id": "cloudflare", "name": "Cloudflare"]]])
        case "/tochat/images/v1/images/img_result/content": return image()
        case "/tochat/images/v1/images": return try .json(["images": [["id": "img_result", "kind": "generated"]], "nextCursor": NSNull()])
        default: return nil
        }
    }

    func testTheWatermarkComesOffOnlyAfterAgreeingToTheTextShown() async throws {
        var visible = true, version = "1", offered = true, sent: [[String: Any]] = [], failing = false, asked: Set<String> = []
        func notice() -> [String: Any] { ["version": version, "language": "zh", "title": "标题", "body": "正文 " + version] }
        let model = try await model { request in
            if let known = try Self.service(request) { return known }
            switch request.url!.path {
            case "/tochat/images/v1/watermark":
                // The service hides the choice from an iOS version that does not say it has the setting.
                guard offered, request.value(forHTTPHeaderField: "x-covey-image-watermark") == "1" else { return try .json(["code": "not_found"], status: 404) }
                asked.insert(request.httpMethod ?? "GET")
                if request.httpMethod == "PUT" {
                    if failing { throw URLError(.notConnectedToInternet) }
                    let body = try fixtureRequestBody(request); sent.append(body)
                    let wants = body["visible"] as? Bool ?? true
                    guard wants || body["noticeVersion"] as? String == version else { return try .json(["code": "watermark_confirmation_required"], status: 409) }
                    visible = wants
                }
                return try .json(["visible": visible, "confirmedAt": NSNull(), "notice": notice()])
            case "/tochat/images/v1/images/img_result/download":
                return HTTPFixture(status: 200, headers: ["Content-Type": "image/jpeg", "x-covey-visible-label": visible ? "1" : "0"], chunks: [Self.picture])
            case "/tochat/images/v1/images/img_old/download":
                return HTTPFixture(status: 200, headers: ["Content-Type": "image/jpeg", "x-covey-visible-label": "1"], chunks: [Self.picture])
            default: throw URLError(.unsupportedURL)
            }
        }
        let first = try XCTUnwrap(model.imageWatermark?.notice)
        XCTAssertEqual(model.imageWatermark?.visible, true)
        var file = try await model.exportedImage(.remote(RemoteImage(id: "img_old")))
        XCTAssertFalse(file.stillMarked, "nobody asked for it without")

        version = "2"
        var outcome = try await model.changeImageWatermark(agreeingTo: first)
        XCTAssertEqual(outcome, .noticeChanged)
        XCTAssertEqual(model.imageWatermark?.visible, true); XCTAssertEqual(model.imageWatermark?.notice.body, "正文 2")

        failing = true
        do { _ = try await model.changeImageWatermark(agreeingTo: model.imageWatermark?.notice); XCTFail("offline") } catch {}
        XCTAssertEqual(model.imageWatermark?.visible, true)
        failing = false

        outcome = try await model.changeImageWatermark(agreeingTo: model.imageWatermark?.notice)
        XCTAssertEqual(outcome, .done); XCTAssertEqual(model.imageWatermark?.visible, false)
        XCTAssertEqual(sent.last?["noticeVersion"] as? String, "2"); XCTAssertEqual(sent.last?["noticeLanguage"] as? String, "zh")
        file = try await model.exportedImage(.remote(RemoteImage(id: "img_result")))
        XCTAssertEqual(file.data, Self.picture); XCTAssertFalse(file.stillMarked)
        file = try await model.exportedImage(.remote(RemoteImage(id: "img_old")))
        XCTAssertTrue(file.stillMarked)

        _ = try await model.changeImageWatermark(agreeingTo: nil)
        XCTAssertEqual(model.imageWatermark?.visible, true)
        XCTAssertEqual(sent.last?.keys.sorted(), ["visible"])
        XCTAssertEqual(asked, ["GET", "PUT"], "reading and changing both say this version has the setting")

        offered = false
        try await model.refreshImageWatermark()
        XCTAssertNil(model.imageWatermark)
    }

    func testAReportNamesThePicture() async throws {
        var sent: [String: Any] = [:]
        let model = try await model { request in
            if let known = try Self.service(request) { return known }
            switch request.url!.path {
            case "/tochat/images/v1/jobs": return try .json(imageJobFixture("completed", seq: 1))
            case "/mobile/reports": sent = try fixtureRequestBody(request); return try .json(["ok": true, "id": UUID().uuidString])
            default: throw URLError(.unsupportedURL)
            }
        }
        _ = await model.submitImage(ImageSubmission(prompt: "一只猫"), inNewConversation: true)
        try await fixtureWaitUntil { model.conversation?.messages.last?.imageTasks?.first?.phase == .completed }
        let message = try XCTUnwrap(model.conversation?.messages.last), image = try XCTUnwrap(message.imageTasks?.first?.result)
        try await model.submitPictureReport(image, comment: "不合适")
        XCTAssertEqual(sent["messageID"] as? String, message.id.uuidString); XCTAssertEqual(sent["category"] as? String, "unsafe"); XCTAssertEqual(sent["comment"] as? String, "不合适")
        XCTAssertTrue(try XCTUnwrap(sent["content"] as? String).hasPrefix("image: img_result\nmodel: "))
        do { try await model.submitPictureReport(RemoteImage(id: "img_elsewhere"), comment: ""); XCTFail("not in this chat") } catch {}
    }

    func testAnOlderServerStillGivesTheFile() async throws {
        let model = try await model { request in
            if let known = try Self.service(request) { return known }
            return try .json(["code": "not_found"], status: 404)
        }
        XCTAssertNil(model.imageWatermark)
        let file = try await model.exportedImage(.remote(RemoteImage(id: "img_result")))
        XCTAssertEqual(file.data, Self.picture); XCTAssertFalse(file.stillMarked)
        XCTAssertTrue(TestURLProtocol.requests.contains { $0.url?.query == "variant=original" })
    }

    func testAPictureFromThePageBecomesAConversationThatRemembersIt() async throws {
        let model = try await model { request in
            if let known = try Self.service(request) { return known }
            if ["/tochat/images/v1/jobs", "/tochat/images/v1/jobs/job_1/retry"].contains(request.url!.path) { return try .json(imageJobFixture("completed", seq: 1)) }
            throw URLError(.unsupportedURL)
        }
        XCTAssertEqual(model.selectedImageModel?.id, "flash")
        model.chooseImageModel("pro")
        XCTAssertEqual(model.selectedImageModel?.id, "flash"); XCTAssertEqual(model.errorNotice?.title, "当前套餐不包含此模型")
        model.dismissError(try XCTUnwrap(model.errorNotice?.id), retry: true)
        XCTAssertEqual(model.sheet, .subscription); model.sheet = nil
        let accepted = await model.submitImage(ImageSubmission(prompt: " 一只猫 "), inNewConversation: true)
        XCTAssertTrue(accepted); XCTAssertNotEqual(model.conversation?.messages.last?.imageTasks?.first?.phase, .idle)
        try await fixtureWaitUntil { model.conversation?.messages.last?.imageTasks?.first?.phase == .completed && model.openImageTask == nil }
        let chat = try XCTUnwrap(model.conversation)
        XCTAssertEqual(chat.messages.map(\.text), ["一只猫", ""]); XCTAssertEqual(chat.title, "一只猫")
        await model.newConversation()
        await model.openConversation(chat.id)
        XCTAssertEqual(model.conversation?.messages.last?.imageTasks?.first?.result?.id, "img_result")
        XCTAssertNil(model.errorNotice)

        model.regenerateImage(message: try XCTUnwrap(chat.messages.last?.id))
        XCTAssertEqual(model.conversation?.messages.last?.replyVersionCount, 2)
        try await fixtureWaitUntil { model.openImageTask == nil }
        XCTAssertEqual(model.conversation?.messages.last?.imageTasks?.first?.phase, .completed)
    }

    func testTemplatesComeFromTheServiceAndStayWithoutIt() async throws {
        var offline = false, tags: [String?] = []
        let model = try await model { request in
            if let known = try Self.service(request) { return known }
            switch request.url!.path {
            case "/tochat/images/v1/templates":
                if offline { throw URLError(.notConnectedToInternet) }
                tags.append(request.value(forHTTPHeaderField: "If-None-Match"))
                if tags.count > 1 { return HTTPFixture(status: 304, chunks: []) }
                var answer = try HTTPFixture.json(["version": 1, "categories": [["id": "new", "title": "新分类"]],
                    "templates": [["id": "x", "category": "new", "title": "标题", "prompt": "描述", "aspectRatio": "3:4", "needsPhoto": false, "thumb": "https://pictures.invalid/x.jpg", "image": NSNull()]]])
                answer.headers["ETag"] = "\"1\""
                return answer
            case "/x.jpg":
                XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"), "a public file is asked for without the session")
                return Self.image()
            default: throw URLError(.unsupportedURL)
            }
        }
        XCTAssertEqual(model.imageTemplates.templates.count, 12)
        XCTAssertTrue(model.imageTemplates.templates.allSatisfy { $0.wantsPhoto == ($0.category == "photo") && $0.thumb == nil })
        await model.refreshImageTemplates()
        XCTAssertEqual(model.imageTemplates.templates.map(\.aspect), [ImageAspect(width: 3, height: 4)])
        let sample = try await model.templateSample("https://pictures.invalid/x.jpg")
        XCTAssertEqual(sample, Self.picture)
        await model.refreshImageTemplates()
        XCTAssertEqual(tags, [nil, "\"1\""])
        offline = true
        await model.refreshImageTemplates()
        XCTAssertEqual(model.imageTemplates.categories.map(\.title), ["新分类"])
        do { _ = try await model.templateSample("http://pictures.invalid/x.jpg"); XCTFail("only over HTTPS") } catch {}
    }

    /// The page shows what Desktop shows: the same 36, in the same order, each with the picture that comes with the app.
    func testThePageShowsDesktopsIdeasInDesktopsOrder() throws {
        let ios = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let pictures = ios.deletingLastPathComponent().appending(path: "packages/desktop/frontend/src/assets/image-ideas")
        let ideas = ImageIdeas.load(list: ios.appending(path: "Covey/Resources/ImageIdeas.json"), shapes: pictures.appending(path: "shapes.json"))
        XCTAssertEqual(ideas.order.count, 36)
        XCTAssertEqual(ideas.ideas.count, 24)
        let page = ideas.dress(.builtIn, language: "zh-Hans-CN")
        XCTAssertEqual(page.templates.map(\.id), ideas.order)
        XCTAssertEqual(page.categories, ImageTemplateCatalog.builtIn.categories)
        for template in page.templates {
            XCTAssertEqual(template.thumb, ImageIdeas.scheme + template.id)
            XCTAssertEqual(template.image, template.thumb)
            XCTAssertTrue(FileManager.default.fileExists(atPath: pictures.appending(path: template.id + ".jpg").path), template.id)
            XCTAssertFalse(template.title.isEmpty || template.prompt.isEmpty, template.id)
        }
        // The service's own templates keep their words and what they ask for; our ideas never ask for a photo.
        let own = Set(ideas.ideas.map(\.id))
        XCTAssertEqual(page.templates.filter { !own.contains($0.id) }.sorted { $0.id < $1.id }.map(\.title), ImageTemplate.builtIn.sorted { $0.id < $1.id }.map(\.title))
        XCTAssertTrue(page.templates.allSatisfy { $0.wantsPhoto == (!own.contains($0.id) && $0.category == "photo") })
        let neon = try XCTUnwrap(page.templates.first { $0.id == "neon-alley" })
        XCTAssertEqual(neon.title, "霓虹雨巷")
        XCTAssertEqual(neon.aspect, ImageAspect(width: 9, height: 16))
        XCTAssertEqual(ideas.dress(.builtIn, language: "zh-HK").templates.first { $0.id == "ramen-steam" }?.title, "熱湯麵")
        XCTAssertEqual(ideas.dress(.builtIn, language: "zh-TW").templates.first { $0.id == "ramen-steam" }?.title, "熱湯麵")
        XCTAssertEqual(ideas.dress(.builtIn, language: "en-GB").templates.first { $0.id == "ramen-steam" }?.title, "Hot ramen")

        // A sample of the service that is also in the app is not shown twice, and its marked picture is not used.
        var marked = ImageTemplateCatalog.builtIn
        marked.templates = marked.templates.map { var template = $0; template.thumb = "https://pictures.invalid/" + $0.id + ".jpg"; template.image = template.thumb; return template }
        var later = ImageTemplate(id: "later", category: "design", title: "以后", prompt: "以后的模板")
        later.thumb = "https://pictures.invalid/later.jpg"
        marked.templates.insert(later, at: 0)
        let mixed = ideas.dress(marked, language: "zh")
        XCTAssertEqual(mixed.templates.map(\.id), ideas.order + ["later"])
        XCTAssertEqual(mixed.templates.filter { !ImageIdeas.isOwn($0.thumb) }.map(\.id), ["later"])
        // Only what the service lists as a category is shown, and without the pictures nothing changes.
        var photos = ImageTemplateCatalog.builtIn
        photos.categories.removeAll { $0.id != "photo" }
        XCTAssertEqual(ideas.dress(photos, language: "zh").templates.count, 12 + ideas.ideas.filter { $0.category == "photo" }.count)
        XCTAssertEqual(ImageIdeas().dress(marked, language: "zh"), marked)

        // Decoded to fill the card, never larger than the file.
        XCTAssertEqual(ideas.pixels("covey-idea:crest", filling: 600, 750), 750)
        XCTAssertEqual(ideas.pixels("covey-idea:whale-city", filling: 600, 750), 1280)
        XCTAssertEqual(ideas.pixels("covey-idea:neon-alley", filling: 600, 750), 1067)
        XCTAssertNil(ideas.pixels("https://pictures.invalid/x.jpg", filling: 600, 750))
        XCTAssertNil(ImageIdeas.file("https://pictures.invalid/x.jpg"))
    }

    func testEditingAnOldQuestionLinksTheCopiedPictures() async throws {
        var links: [[String: Any]] = []
        let model = try await model { request in
            if let known = try Self.service(request) { return known }
            switch request.url!.path {
            case "/tochat/images/v1/jobs": return try .json(imageJobFixture("completed", seq: 1))
            case "/tochat/images/v1/images/links": links.append(try fixtureRequestBody(request)); return try .json(["ok": true])
            default: return .stream([try fixtureDelta(text: "好"), try fixtureDelta(finish: "stop"), "[DONE]"])
            }
        }
        _ = await model.submitImage(ImageSubmission(prompt: "一只猫"), inNewConversation: true)
        try await fixtureWaitUntil { model.conversation?.messages.last?.imageTasks?.first?.phase == .completed && model.openImageTask == nil }
        model.draft = "谢谢"; model.sendDraft()
        try await fixtureWaitUntil { !model.isGenerating }
        let first = try XCTUnwrap(model.conversation)
        try await model.editUserMessage(first.messages[2].id, text: "再说一次")
        try await fixtureWaitUntil { !model.isGenerating && model.conversation?.imagesToLink == nil }
        let copy = try XCTUnwrap(model.conversation)
        XCTAssertNotEqual(copy.id, first.id)
        XCTAssertEqual(links.first?["conversationId"] as? String, copy.syncedID)
        XCTAssertEqual(links.first?["images"] as? [[String: String]], [["imageId": "img_result", "messageId": copy.messages[1].syncedID]])
    }

    func testTheChatModelsCallMakesAPictureAndTheReplyGoesOn() async throws {
        var rounds: [[String: Any]] = []
        let model = try await model { request in
            if let known = try Self.service(request) { return known }
            switch request.url!.path {
            case "/tochat/images/v1/jobs":
                let body = try fixtureRequestBody(request)
                XCTAssertEqual((body["tool"] as? [String: Any])?["callId"] as? String, "call_1")
                XCTAssertNil(body["prompt"]); XCTAssertNil(body["aspectRatio"])
                XCTAssertTrue(request.value(forHTTPHeaderField: "Idempotency-Key")?.hasPrefix("tool-") == true)
                return try .json(imageJobFixture("completed", seq: 1, extra: ["tool": ["callId": "call_1", "result": #"{"status":"completed","image_id":"img_result"}"#]]))
            case "/tochat/v1/chat/completions":
                XCTAssertEqual(request.value(forHTTPHeaderField: "x-covey-image-tools"), "1")
                rounds.append(try fixtureRequestBody(request))
                if rounds.count > 1 { return .stream([try fixtureDelta(text: "画好了。"), try fixtureDelta(finish: "stop"), "[DONE]"]) }
                return .stream([#"{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"covey_image","arguments":"{\"action\":"}}]}}]}"#,
                    #"{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"generate\"}"}}]},"finish_reason":"tool_calls"}]}"#, "[DONE]"])
            default: throw URLError(.unsupportedURL)
            }
        }
        model.draft = "画一只猫"; model.sendDraft()
        try await fixtureWaitUntil { !model.isGenerating }
        let reply = try XCTUnwrap(model.conversation?.messages.last)
        XCTAssertNil(model.errorNotice?.title)
        XCTAssertEqual(reply.text, "画好了。"); XCTAssertEqual(reply.status, .complete)
        XCTAssertEqual(reply.imageTasks?.first?.phase, .completed)
        let answer = try XCTUnwrap((rounds.last?["messages"] as? [[String: Any]])?.last)
        XCTAssertEqual(answer["role"] as? String, "tool"); XCTAssertEqual(answer["tool_call_id"] as? String, "call_1")
        XCTAssertEqual(answer["content"] as? String, #"{"status":"completed","image_id":"img_result"}"#)

        // The next question still carries the call and its result, so "that picture" can be found.
        model.draft = "改成黄昏"; model.sendDraft()
        try await fixtureWaitUntil { !model.isGenerating }
        let history = try XCTUnwrap(rounds.last?["messages"] as? [[String: Any]])
        let position = try XCTUnwrap(history.firstIndex { $0["tool_calls"] != nil })
        XCTAssertEqual(history[position + 1]["role"] as? String, "tool")
        XCTAssertEqual(history[position + 2]["content"] as? String, "画好了。")
    }

    /// A photo in an ordinary message stays out of the image service until the person has agreed to it.
    func testAnAttachedPictureGoesNowhereNewBeforeConsent() async throws {
        let consents = Consents(); consents.given = ["deepseek.chat", "deepseek.moderation"]
        var rounds: [[String: Any]] = [], asks = false
        let image = { (path: String) in TestURLProtocol.requests.filter { $0.url?.path == "/tochat/images/v1/" + path }.count }
        let call = { (id: String) in [#"{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"\#(id)","function":{"name":"covey_image","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}"#, "[DONE]"] }
        let model = try await model(consent: consents) { request in
            if let known = try Self.service(request) { return known }
            switch request.url!.path {
            case "/tochat/images/v1/uploads": return try .json(["id": "img_mine", "kind": "upload"], status: 201)
            case "/tochat/images/v1/jobs": return try .json(imageJobFixture("completed", seq: 1, extra: ["tool": ["callId": "call_2", "result": #"{"status":"completed"}"#]]))
            case "/tochat/v1/chat/completions":
                rounds.append(try fixtureRequestBody(request))
                let done = [try fixtureDelta(text: "好的。"), try fixtureDelta(finish: "stop"), "[DONE]"]
                return .stream(!asks || rounds.count > 3 ? done : call("call_\(rounds.count - 1)"))
            default: throw URLError(.unsupportedURL)
            }
        }
        let file = directories[directories.count - 1].appending(path: "photo.jpg"); try Self.picture.write(to: file)
        await model.importAttachment(from: file, context: model.draftInputContext())
        XCTAssertEqual(model.draftAttachments.count, 1)
        model.draft = "这是什么？"; model.sendDraft()
        try await fixtureWaitUntil { !model.isGenerating }
        XCTAssertEqual(rounds.count, 1); XCTAssertNil(model.errorNotice)
        XCTAssertEqual(image("uploads"), 0); XCTAssertEqual(image("jobs"), 0); XCTAssertNil(model.aiDataDisclosure)

        // The question comes before anything is sent.
        asks = true
        model.draft = "改成黄昏"; model.sendDraft()
        try await fixtureWaitUntil { model.aiDataDisclosure != nil }
        XCTAssertEqual(model.aiDataDisclosure?.providers.map(\.title), ["火山引擎（豆包）", "Cloudflare"])
        XCTAssertEqual(image("uploads"), 0); XCTAssertEqual(image("jobs"), 0)
        model.resolveAIDataDisclosure(try XCTUnwrap(model.aiDataDisclosure?.id), allowed: true)
        try await fixtureWaitUntil { !model.isGenerating }
        // Agreed: the picture gets its name first, the model is told it, and its next request makes the image.
        XCTAssertEqual(image("uploads"), 1); XCTAssertEqual(image("jobs"), 1); XCTAssertEqual(rounds.count, 4)
        let told = try XCTUnwrap((rounds[2]["messages"] as? [[String: Any]])?.last?["content"] as? String)
        XCTAssertTrue(told.contains("img_mine")); XCTAssertNotNil(try JSONSerialization.jsonObject(with: Data(told.utf8)))
        XCTAssertEqual(model.conversation?.messages.last?.imageTasks?.count, 1)
    }

    func testDecliningInChatSendsNothing() async throws {
        let consents = Consents(); consents.given = ["deepseek.chat", "deepseek.moderation"]
        var rounds: [[String: Any]] = []
        let model = try await model(consent: consents) { request in
            if let known = try Self.service(request) { return known }
            guard request.url!.path == "/tochat/v1/chat/completions" else { throw URLError(.unsupportedURL) }
            rounds.append(try fixtureRequestBody(request))
            if rounds.count > 1 { return .stream([try fixtureDelta(text: "好的。"), try fixtureDelta(finish: "stop"), "[DONE]"]) }
            return .stream([#"{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"covey_image","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}"#, "[DONE]"])
        }
        model.draft = "画一只猫"; model.sendDraft()
        try await fixtureWaitUntil { model.aiDataDisclosure != nil }
        model.resolveAIDataDisclosure(try XCTUnwrap(model.aiDataDisclosure?.id), allowed: false)
        try await fixtureWaitUntil { !model.isGenerating }
        XCTAssertFalse(TestURLProtocol.requests.contains { ["/tochat/images/v1/jobs", "/tochat/images/v1/uploads"].contains($0.url?.path ?? "") })
        XCTAssertTrue(((rounds.last?["messages"] as? [[String: Any]])?.last?["content"] as? String)?.contains("consent_declined") == true)
        XCTAssertEqual(model.conversation?.messages.last?.text, "好的。")
    }

    func testTheLastAnswerStaysThroughABadConnectionAndNothingIsSentOnIt() async throws {
        var reachable = true, closed = false
        let model = try await model { request in
            guard reachable else { throw URLError(.timedOut) }
            if closed, request.url!.path.hasSuffix("/capabilities") { return try .json(["enabled": false, "models": []]) }
            return try Self.service(request) ?? .json([:], status: 404)
        }
        XCTAssertEqual(model.imageServiceState, .ready)
        reachable = false
        await model.refreshImageCapabilities()
        XCTAssertEqual(model.imageServiceState, .ready); XCTAssertEqual(model.selectedImageModel?.id, "flash")

        // Signed in again without a connection: the kept answer fills the page, but it is asked for anew before anything goes out.
        try? await model.acceptSession(AuthSession(token: fixtureSessionToken, profile: fixtureProfile()), from: fixtureServiceURL)
        XCTAssertEqual(model.imageServiceState, .ready); XCTAssertEqual(model.selectedImageModel?.id, "flash")
        let sent = await model.submitImage(ImageSubmission(prompt: "一只猫"), inNewConversation: true)
        XCTAssertFalse(sent); XCTAssertNotNil(model.errorNotice)
        XCTAssertFalse(TestURLProtocol.requests.contains { $0.url?.path == "/tochat/images/v1/jobs" })

        reachable = true; closed = true
        await model.refreshImageCapabilities()
        XCTAssertEqual(model.imageServiceState, .closed); XCTAssertNil(model.imageCapabilities)
    }

    func testWithoutTheServiceTheChatIsUnchanged() async throws {
        let model = try await model { request in
            if let known = try Self.service(request, capabilities: false) { return known }
            XCTAssertNil(request.value(forHTTPHeaderField: "x-covey-image-tools"))
            return .stream([try fixtureDelta(text: "你好"), try fixtureDelta(finish: "stop"), "[DONE]"])
        }
        XCTAssertNil(model.imageCapabilities); XCTAssertEqual(model.imageServiceState, .unreachable)
        let accepted = await model.submitImage(ImageSubmission(prompt: "一只猫"), inNewConversation: true)
        XCTAssertFalse(accepted)
        model.draft = "你好"; model.sendDraft()
        try await fixtureWaitUntil { !model.isGenerating }
        XCTAssertEqual(model.conversation?.messages.last?.text, "你好")
    }
}
