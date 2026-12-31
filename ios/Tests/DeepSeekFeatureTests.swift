import Foundation
import XCTest
import Combine
@testable import CoveyChatCore

@MainActor
final class DeepSeekFeatureTests: XCTestCase {
    private var directories: [URL] = []
    override func tearDownWithError() throws { for url in directories { try FileManager.default.removeItem(at: url) }; directories = [] }

    func testComposerThinkingSelectsFlashAndProEfforts() async throws {
        let (model, _) = try await fixture()
        model.officialModels.append(ChatModel(id: OfficialChatPolicy.deepSeekProID, name: "DeepSeek V4 Pro",
            model: OfficialChatPolicy.deepSeekProID, source: .official, baseURL: nil, efforts: ["high", "max"], allowed: true))
        let models = Array(repeating: OfficialChatPolicy.modelID, count: 4) + [OfficialChatPolicy.deepSeekProID]
        let efforts: [String?] = [nil, "low", "high", "max", "max"]
        for index in efforts.indices {
            await model.chooseComposerThinking(model.composerThinkingSteps[index])
            XCTAssertEqual(model.selectedModel?.model, models[index])
            XCTAssertEqual(model.reasoningEffort, efforts[index])
            XCTAssertEqual(model.thinkingEnabled, index > 0)
            XCTAssertEqual(model.composerThinkingIndex, index)
        }
        XCTAssertEqual(model.composerModelSelectionID, model.officialModels.first { $0.model == OfficialChatPolicy.modelID }?.id)
    }

    /// The server stopped offering DeepSeek V4 Pro on 2026-12-24.
    func testRetiredProLeavesTheFlashLevelsAndMovesOldChoicesToFlash() async throws {
        let (model, _) = try await fixture()
        XCTAssertEqual(model.composerThinkingSteps.map(\.effort), [nil, "low", "high", "max"])
        XCTAssertTrue(model.composerThinkingSteps.allSatisfy { $0.modelID == OfficialChatPolicy.modelID })
        model.selectedModelID = "official-" + OfficialChatPolicy.deepSeekProID
        model.draft = "你好"
        XCTAssertEqual(model.selectedModel?.model, OfficialChatPolicy.modelID)
        XCTAssertTrue(model.canSend)
    }

    func testExplicitSearchRunsOnceAndPreservesThinkingOffReminderAndTitle() async throws {
        let (model, store) = try await fixture()
        await model.chooseComposerThinking(ComposerThinkingStep.deepSeek[0])
        TestURLProtocol.install { request in
            if request.url?.path == "/tochat/deepseek/proxy/v1/tools/search" {
                return try .json(["results": [["title": "来源", "url": "https://example.com/source", "snippet": "可核对资料"]]])
            }
            XCTAssertEqual(request.url?.path, "/tochat/v1/chat/completions")
            XCTAssertEqual(request.url?.host, "api.fixture.invalid")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer " + fixtureSessionToken)
            let body = try fixtureRequestBody(request)
            XCTAssertEqual((body["thinking"] as? [String: String])?["type"], "disabled")
            XCTAssertEqual(body["max_tokens"] as? Int, 393_216, "the service takes 8,192 when no number is named")
            XCTAssertNil(body["reasoning_effort"])
            let tools = (body["tools"] as? [[String: Any]])?.compactMap { $0["type"] as? String }
            XCTAssertEqual((body["safety_check"] as? [String: String])?["level"], "high")
            XCTAssertEqual((body["title"] as? [String: Bool])?["enabled"], true)
            XCTAssertNil(tools)
            let rows = try XCTUnwrap(body["messages"] as? [[String: Any]])
            XCTAssertEqual(rows.first?["role"] as? String, "system")
            XCTAssertEqual(rows.first?["content"] as? String, CoveyPrompt.render(webSearch: true, providedSearchResults: true, memory: .automatic))
            XCTAssertEqual(rows.dropFirst().first?["role"] as? String, "latest_reminder")
            XCTAssertTrue((rows.dropFirst().first?["content"] as? String)?.contains(",,App,") == true)
            XCTAssertEqual(rows.last?["role"] as? String, "user")
            return .stream([try fixtureDelta(text: "已核对来源", finish: nil), Self.finalChunk, "[DONE]"])
        }
        model.draft = "查一下今天的新闻"
        model.sendDraft()
        try await fixtureWaitUntil { !model.isGenerating }
        let current = try XCTUnwrap(model.conversation)
        XCTAssertEqual(current.title, "云端会话标题")
        XCTAssertEqual(current.messages.last?.citations?.first?.url, "https://example.com/source")
        XCTAssertEqual(current.messages.last?.serverToolCalls?.count, 1)
        XCTAssertEqual(current.thinkingEnabled, false)
        XCTAssertEqual(TestURLProtocol.requests.filter { $0.url?.path == "/tochat/deepseek/proxy/v1/tools/search" }.count, 1)
        let restored = try await store.load(id: current.id, owner: current.owner)
        XCTAssertEqual(restored, current)
        XCTAssertEqual(TestURLProtocol.inferenceRequests.count, 1)
        XCTAssertFalse(current.messages.last?.text.contains("隐藏的决策草稿") == true)
        XCTAssertFalse(TestURLProtocol.requests.contains { $0.url?.path == "/tochat/title" })

        TestURLProtocol.install { request in
            if request.url?.path == "/tochat/deepseek/proxy/v1/tools/search" { return try .json(["results": []] as [String: Any]) }
            let rows = try XCTUnwrap(fixtureRequestBody(request)["messages"] as? [[String: Any]])
            let previous = try XCTUnwrap(rows.first { $0["role"] as? String == "assistant" })
            XCTAssertNotNil(previous["server_tool_calls"], "Read-link signatures must survive the native follow-up round")
            XCTAssertEqual(rows.filter { $0["role"] as? String == "latest_reminder" }.count, 2)
            return .stream([try fixtureDelta(text: "后续回答", finish: "stop"), "[DONE]"])
        }
        model.draft = "继续"
        model.sendDraft()
        try await fixtureWaitUntil { !model.isGenerating }
    }

    func testContentFilterRetractsAlreadyStreamedTextAndReasoningFromStorage() async throws {
        let (model, store) = try await fixture()
        TestURLProtocol.install { _ in
            let first = try fixtureDelta(text: "应撤回的正文")
            let reasoning = try fixtureDelta(reasoning: "应撤回的思考")
            // Exceed URLSession's MIME-sniff prefix so the first text really arrives before EOF.
            let prefix = ": " + String(repeating: " ", count: 2048) + "\n\ndata: " + first + "\n\n"
            return HTTPFixture(headers: ["Content-Type": "text/event-stream", "X-Content-Type-Options": "nosniff"], chunks: [
                Data(prefix.utf8), Data("data: {\"choices\":[],\"search_progress\":{\"phase\":\"searching\",\"query\":\"测试资料\"}}\n\n".utf8), Data(("data: " + reasoning + "\n\n").utf8), Data(#"data: {"choices":[{"index":0,"delta":{"content":""},"finish_reason":"content_filter"}]}"#.appending("\n\n").utf8),
                Data("data: [DONE]\n\n".utf8)
            ], delayNanoseconds: 200_000_000)
        }
        model.draft = "审核测试"
        var observedPartial = false
        let observer = model.$conversation.sink { value in
            if value?.messages.last?.text == "应撤回的正文" { observedPartial = true }
        }
        defer { observer.cancel() }
        model.sendDraft()
        try await fixtureWaitUntil { !model.isGenerating }
        XCTAssertTrue(observedPartial, "The published partial answer must be retracted, not merely hidden at decode time")
        let current = try XCTUnwrap(model.conversation)
        XCTAssertEqual(current.messages.last?.text, DeepSeekMetadata.refusal)
        XCTAssertEqual(current.messages.last?.reasoning, "")
        XCTAssertEqual(current.messages.last?.finishReason, "content_filter")
        XCTAssertNil(current.messages.last?.citations)
        XCTAssertNil(current.messages.last?.activityTrace)
        XCTAssertNil(current.messages.last?.searchProgress)
        let saved = try await store.load(id: current.id, owner: current.owner)
        XCTAssertFalse(String(decoding: try JSONEncoder().encode(saved), as: UTF8.self).contains("应撤回"))
    }

    func testRefusedTurnIsLeftOutOfLaterRequests() async throws {
        let (model, _) = try await fixture()
        TestURLProtocol.install { request in
            if request.url?.path == "/tochat/deepseek/proxy/v1/tools/search" { return try .json(["results": []] as [String: Any]) }
            return .stream([try fixtureDelta(text: "", finish: "content_filter"), "[DONE]"])
        }
        model.draft = "会被拒绝的原文"; model.sendDraft()
        try await fixtureWaitUntil { !model.isGenerating }
        XCTAssertEqual(model.conversation?.messages.last?.finishReason, "content_filter")

        var sent: [[String: Any]] = []
        TestURLProtocol.install { request in
            if request.url?.path == "/tochat/deepseek/proxy/v1/tools/search" { return try .json(["results": []] as [String: Any]) }
            sent = try XCTUnwrap(fixtureRequestBody(request)["messages"] as? [[String: Any]])
            return .stream([try fixtureDelta(text: "正常回答", finish: "stop"), "[DONE]"])
        }
        model.draft = "正常的问题"; model.sendDraft()
        try await fixtureWaitUntil { !model.isGenerating }
        let text = String(decoding: try JSONSerialization.data(withJSONObject: sent), as: UTF8.self)
        XCTAssertTrue(text.contains("正常的问题"))
        XCTAssertFalse(text.contains("会被拒绝的原文"), "A refused message must not make every later request refused too")
        XCTAssertFalse(text.contains(DeepSeekMetadata.refusal))
        XCTAssertEqual(model.conversation?.messages.last?.text, "正常回答")
        XCTAssertEqual(model.conversation?.messages.count, 4, "The refused turn stays visible in the conversation")
    }

    func testRegeneratingARefusedReplyStillSendsItsMessage() async throws {
        let (model, _) = try await fixture()
        TestURLProtocol.install { request in
            if request.url?.path == "/tochat/deepseek/proxy/v1/tools/search" { return try .json(["results": []] as [String: Any]) }
            return .stream([try fixtureDelta(text: "", finish: "content_filter"), "[DONE]"])
        }
        model.draft = "再试一次的问题"; model.sendDraft()
        try await fixtureWaitUntil { !model.isGenerating }
        var sent = ""
        TestURLProtocol.install { request in
            if request.url?.path == "/tochat/deepseek/proxy/v1/tools/search" { return try .json(["results": []] as [String: Any]) }
            sent = String(decoding: try JSONSerialization.data(withJSONObject: fixtureRequestBody(request)), as: UTF8.self)
            return .stream([try fixtureDelta(text: "第二次", finish: "stop"), "[DONE]"])
        }
        let refused = try XCTUnwrap(model.conversation?.messages.last?.id)
        model.regenerateReply(refused)
        try await fixtureWaitUntil { !model.isGenerating }
        XCTAssertEqual(model.conversation?.messages.last?.text, "第二次")
        XCTAssertTrue(sent.contains("再试一次的问题"), "The turn being answered is always checked in full")
    }

    func testSafetyCheckBlockedTurnIsLeftOutOfLaterRequests() async throws {
        let (model, _) = try await fixture()
        var sent = ""
        TestURLProtocol.install(handleMobileAccess: false) { request in
            switch request.url?.path {
            case "/mobile/moderation":
                let text = try XCTUnwrap(fixtureRequestBody(request)["text"] as? String)
                return try .json(["allowed": text != "被拦截的原文", "closed": false])
            case "/mobile/entitlements": return try .json(["internal": false, "unlimited": false, "moderationExempt": false])
            case "/tochat/deepseek/proxy/v1/tools/search": return try .json(["results": []] as [String: Any])
            default:
                sent = String(decoding: try JSONSerialization.data(withJSONObject: fixtureRequestBody(request)), as: UTF8.self)
                return .stream([try fixtureDelta(text: "正常回答", finish: "stop"), "[DONE]"])
            }
        }
        model.draft = "被拦截的原文"; model.sendDraft()
        try await fixtureWaitUntil { !model.isGenerating }
        XCTAssertEqual(model.conversation?.messages.last?.status, .failed)
        XCTAssertEqual(model.conversation?.messages.last?.finishReason, RefusedTurnContext.policyBlocked)
        XCTAssertTrue(TestURLProtocol.inferenceRequests.isEmpty)
        model.draft = "正常的问题"; model.sendDraft()
        try await fixtureWaitUntil { !model.isGenerating }
        XCTAssertTrue(sent.contains("正常的问题"))
        XCTAssertFalse(sent.contains("被拦截的原文"))
        XCTAssertEqual(model.conversation?.messages.last?.text, "正常回答")
    }

    func testRefusedTurnContextKeepsOtherTurnsAndTheCurrentOne() {
        func user(_ text: String) -> ChatMessage { ChatMessage(role: .user, text: text) }
        func reply(_ text: String, _ reason: String? = "stop") -> ChatMessage { var m = ChatMessage(role: .assistant, text: text); m.finishReason = reason; return m }
        let messages = [reply("开场白"), user("一"), reply("答一"), user("坏"), reply("拒", "content_filter"),
                        user("二"), reply("答二"), user("拦"), reply("", "policy_blocked"), user("当前"), reply("拒", "content_filter")]
        XCTAssertEqual(RefusedTurnContext.context(messages).map(\.text), ["开场白", "一", "答一", "二", "答二", "当前", "拒"])
        XCTAssertEqual(RefusedTurnContext.context([user("只此一条")]).map(\.text), ["只此一条"])
        XCTAssertEqual(RefusedTurnContext.context([]).count, 0)
    }

    func testLateServerTitleDoesNotOverwriteManualRename() async throws {
        let (model, _) = try await fixture()
        TestURLProtocol.install { _ in .stream([try fixtureDelta(text: "回答"), Self.finalChunk, "[DONE]"], delayNanoseconds: 150_000_000) }
        model.draft = "标题测试"; model.sendDraft()
        let id = try XCTUnwrap(model.conversation?.id)
        await model.renameConversation(id, title: "我的手动标题")
        try await fixtureWaitUntil { !model.isGenerating }
        XCTAssertEqual(model.conversation?.title, "我的手动标题")
    }

    func testReminderAndTTSUseDocumentedWireFormats() async throws {
        XCTAssertEqual(DeepSeekMetadata.reminder(date: Date(timeIntervalSince1970: 0), timeZone: TimeZone(secondsFromGMT: 0)!, language: "zh-Hans"), "1970-01-01,星期四,,App,中文")
        var wav = Data(repeating: 0, count: 44)
        wav.replaceSubrange(0..<4, with: Data("RIFF".utf8)); wav.replaceSubrange(8..<12, with: Data("WAVE".utf8))
        let expected = wav
        TestURLProtocol.install { request in
            XCTAssertEqual(request.url?.path, "/tochat/deepseek/proxy/v1/tools/tts")
            XCTAssertEqual(request.url?.host, "api.fixture.invalid")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer " + fixtureSessionToken)
            let body = try fixtureRequestBody(request)
            XCTAssertEqual(body["voice_id"] as? String, "stella")
            XCTAssertEqual(body["text"] as? String, "需要朗读的正文")
            XCTAssertEqual(body["format"] as? String, "wav")
            XCTAssertEqual(body["filter_markdown"] as? Bool, true)
            return HTTPFixture(headers: ["Content-Type": "audio/wav"], chunks: [expected])
        }
        let actual = try await SpeechSynthesisService(client: TestURLProtocol.client()).synthesize("需要朗读的正文", apiKey: fixtureSessionToken, origin: URL(string: "https://api.fixture.invalid")!)
        XCTAssertEqual(actual, expected)
    }

    func testOfficialChatSendsOnlyTheCoveySessionAndAGateway401AsksForSignIn() async throws {
        TestURLProtocol.install(handleDirectAccess: false) { request in
            XCTAssertEqual(request.url?.host, fixtureServiceURL.host)
            XCTAssertEqual(request.url?.path, "/tochat/v1/chat/completions")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer " + fixtureSessionToken)
            return try .json(["detail": "登录已过期"], status: 401)
        }
        let official = ChatModel(id: OfficialChatPolicy.selectionID, name: "Flash", model: OfficialChatPolicy.modelID, source: .official, baseURL: nil, efforts: [], allowed: true)
        do {
            for try await _ in ChatService(client: TestURLProtocol.client()).stream(model: official, credential: fixtureSessionToken,
                messages: [WireMessage(role: .user, content: "测试")], effort: nil, officialBaseURL: fixtureServiceURL) {}
            XCTFail("A rejected session must fail")
        } catch {
            XCTAssertTrue((error as? ChatError)?.requiresLogin == true)
        }
        XCTAssertFalse(TestURLProtocol.requests.contains { $0.url?.path == "/tochat/deepseek/direct" })
    }

    func testThinkingLimitFromTheGatewayIsShownAsItsOwnMessage() async throws {
        TestURLProtocol.install { _ in
            try .json(["code": "thinking_limit", "detail": "今天的深度思考次数已用完（20/20），关闭深度思考可继续聊天，或升级套餐获得更多次数"], status: 429)
        }
        let official = ChatModel(id: OfficialChatPolicy.selectionID, name: "Flash", model: OfficialChatPolicy.modelID, source: .official, baseURL: nil, efforts: [], allowed: true)
        do {
            for try await _ in ChatService(client: TestURLProtocol.client()).stream(model: official, credential: fixtureSessionToken,
                messages: [WireMessage(role: .user, content: "测试")], effort: nil, officialBaseURL: fixtureServiceURL) {}
            XCTFail("The daily limit must fail")
        } catch {
            guard case .http(429, "thinking_limit", let message) = try XCTUnwrap(error as? ChatError) else { return XCTFail("Expected the gateway's code") }
            XCTAssertTrue(message.contains("20/20"))
        }
    }
    func testMicrophoneAmplitudeIsSilentAtNoiseFloorAndRespondsToSpeechLoudness() {
        XCTAssertEqual(VoiceAmplitude.normalized(decibels: -.infinity), 0)
        XCTAssertGreaterThan(VoiceAmplitude.normalized(decibels: -70), 0)
        XCTAssertEqual(VoiceAmplitude.normalized(decibels: -78), 0)
        XCTAssertGreaterThan(VoiceAmplitude.normalized(decibels: -25), VoiceAmplitude.normalized(decibels: -40))
        XCTAssertEqual(VoiceAmplitude.normalized(decibels: 0), 1)
    }

    private static let finalChunk = #"{"choices":[{"index":0,"delta":{"title":"云端会话标题","annotations":[{"type":"url_citation","url_citation":{"url":"https://example.com/source","title":"可核对来源","start_index":0,"end_index":6}}],"server_tool_calls":[{"index":0,"reasoning_content":"","calls":[{"index":0,"id":"server-test","type":"deepseek_read_url","signature":"fixture-signature","status":"completed"}]}]},"finish_reason":"stop"}]}"#

    private func fixture() async throws -> (AppModel, ConversationStore) {
        TestURLProtocol.installAccountResponses()
        let dir = try fixtureTemporaryDirectory(); directories.append(dir)
        let store = try ConversationStore(url: dir.appending(path: "chat.sqlite3"))
        let prefs = ChatPreferences(defaults: MemoryDefaults(suiteName: nil)!)
        prefs.serviceURL = fixtureServiceURL.absoluteString
        let model = AppModel(preferences: prefs, credentials: MemoryCredentials(), client: TestURLProtocol.client(), store: store, aiConsent: ApprovedAIConsentFixture())
        await model.bootstrap()
        try await model.acceptSession(AuthSession(token: fixtureSessionToken, profile: fixtureProfile()), from: fixtureServiceURL)
        try await model.chooseModel(XCTUnwrap(model.models.first { $0.source == .official }))
        return (model, store)
    }
}
