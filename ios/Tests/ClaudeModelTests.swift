import Foundation
import XCTest
@testable import CoveyChatCore

/// Official Claude models: sold through the shared allowance and answered by the chat gateway.
@MainActor
final class ClaudeModelTests: XCTestCase {
    private var directories: [URL] = []
    override func tearDownWithError() throws { for url in directories { try FileManager.default.removeItem(at: url) }; directories = [] }

    func testCatalogFollowsTheServiceForEveryPlanAndDropsWhatIsNotOnSale() throws {
        for (allowed, expected) in [
            (["claude-haiku-5-5"], ["deepseek-flash", "claude-haiku-5-5"]),
            (["claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-6"], ["deepseek-flash", "claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-6"]),
            (Self.claude.map(\.0), ["deepseek-flash"] + Self.claude.map(\.0)),
        ] {
            let catalog = try Self.catalog(allowed: allowed)
            XCTAssertEqual(catalog.models.map(\.id), ["deepseek-flash"] + Self.claude.map(\.0), "GPT in the same answer stays hidden")
            XCTAssertEqual(catalog.models.filter(\.allowed).map(\.id), expected)
        }
        XCTAssertEqual(try Self.catalog(allowed: []).models.map(\.minimumPlan), [nil, nil, "pro", "pro", "max5"])
        XCTAssertEqual(try Self.catalog(allowed: Self.claude.map(\.0), enabled: false).models.map(\.id), ["deepseek-flash"])
        let broken = Data(#"{"models":[{"id":"deepseek-flash","name":"DeepSeek Flash","efforts":["high"],"enabled":true,"allowed":true,"modes":["chat"]}],"modelPool":{"enabled":"yes"}}"#.utf8)
        XCTAssertEqual(try JSONDecoder().decode(OfficialCatalog.self, from: broken).models.map(\.id), ["deepseek-flash"])
    }

    func testPickerOffersOnlyWhatThePlanOpensAndDeepSeekStaysTheDefault() async throws {
        let model = try await fixture(allowed: ["claude-haiku-5-5"])
        XCTAssertEqual(model.selectedModel?.model, "deepseek-flash")
        XCTAssertEqual(model.composerModelOptions.map(\.model), ["deepseek-flash", "claude-haiku-5-5"])
        XCTAssertEqual(model.models.filter { !$0.allowed }.map(\.minimumPlan), ["pro", "pro", "max5"])
        await model.chooseModel(try XCTUnwrap(model.models.first { $0.model == "claude-opus-5-6" }))
        XCTAssertEqual(model.selectedModel?.model, "deepseek-flash", "a locked model cannot be chosen")

        await model.chooseModel(try XCTUnwrap(model.models.first { $0.model == "claude-haiku-5-5" }))
        XCTAssertEqual(model.reasoningEffort, "high")
        XCTAssertEqual(model.composerThinkingSteps.map(\.effort), ["low", "medium", "high", "xhigh", "max"])
        XCTAssertTrue(model.selectedModel?.media.images == true)
        XCTAssertFalse(model.selectedModel?.media.files == true, "PDF text is read on the phone")
    }

    func testReplyStreamsThroughTheGatewayAndTheChatGetsAName() async throws {
        let model = try await fixture(allowed: ["claude-haiku-5-5"])
        await model.chooseModel(try XCTUnwrap(model.models.first { $0.model == "claude-haiku-5-5" }))
        await model.chooseComposerThinking(try XCTUnwrap(model.composerThinkingSteps.first { $0.effort == "xhigh" }))
        TestURLProtocol.install { request in
            if request.url?.path == "/tochat/title" {
                let body = try fixtureRequestBody(request)
                XCTAssertEqual(body["model"] as? String, "deepseek-flash")
                XCTAssertEqual(body["userText"] as? String, "介绍一下潮汐")
                return try .json(["title": "潮汐的成因"])
            }
            XCTAssertEqual(request.url?.path, "/tochat/v1/chat/completions")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer " + fixtureSessionToken)
            XCTAssertEqual(request.value(forHTTPHeaderField: "x-tochat-mode"), "chat")
            XCTAssertNotNil(request.value(forHTTPHeaderField: "Accept-Language"))
            XCTAssertNil(request.value(forHTTPHeaderField: "x-tora-ios-model-grant"))
            let body = try fixtureRequestBody(request)
            XCTAssertEqual(body["model"] as? String, "claude-haiku-5-5")
            XCTAssertEqual(body["reasoning_effort"] as? String, "xhigh")
            for key in ["max_tokens", "thinking", "safety_check", "title", "tools"] { XCTAssertNil(body[key], key) }
            let roles = (body["messages"] as? [[String: Any]])?.compactMap { $0["role"] as? String }
            XCTAssertEqual(roles, ["system", "user"], "DeepSeek's reminder rows are refused for other models")
            // What the gateway really sends for Claude, extra frames included.
            return .stream([
                #"{"model":"claude-haiku-5-5","choices":[],"input_usage":{"prompt_tokens":20,"completion_tokens":0}}"#,
                #"{"choices":[{"index":0,"delta":{"reasoning_content":"先想月球"},"finish_reason":null}]}"#,
                #"{"choices":[],"reasoning_done":true}"#,
                #"{"choices":[{"index":0,"delta":{"content":"月球引力"},"finish_reason":null}]}"#,
                #"{"choices":[],"tora_response_items":[{"type":"reasoning","id":"thinking_0","encrypted_content":"abc","summary":[],"tora_provider":"anthropic"}]}"#,
                #"{"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":9,"total_tokens":29}}"#,
                "[DONE]",
            ])
        }
        model.draft = "介绍一下潮汐"
        model.sendDraft()
        try await fixtureWaitUntil { !model.isGenerating && model.conversation?.titleGenerated == true }
        let chat = try XCTUnwrap(model.conversation), reply = try XCTUnwrap(chat.messages.last)
        XCTAssertEqual(chat.title, "潮汐的成因")
        XCTAssertEqual(reply.text, "月球引力"); XCTAssertEqual(reply.reasoning, "先想月球")
        XCTAssertEqual(reply.status, .complete); XCTAssertEqual(reply.tokenUsage?.outputTokens, 9)
    }

    func testAllowanceEndingMidReplyKeepsTheTextAndOpensPlans() async throws {
        let model = try await fixture(allowed: ["claude-haiku-5-5"])
        await model.chooseModel(try XCTUnwrap(model.models.first { $0.model == "claude-haiku-5-5" }))
        TestURLProtocol.install { request in
            if request.url?.path == "/tochat/title" { return try .json(["detail": "标题服务暂不可用"], status: 503) }
            return .stream([try fixtureDelta(text: "已经写出的部分"),
                #"{"choices":[{"index":0,"delta":{},"finish_reason":"length"}],"covey_stop":{"code":"model_pool_exhausted","detail":"5 小时额度不足，也可以升级套餐"}}"#, "[DONE]"])
        }
        model.draft = "写一篇长文"
        model.sendDraft()
        try await fixtureWaitUntil { !model.isGenerating }
        XCTAssertEqual(model.conversation?.messages.last?.text, "已经写出的部分")
        XCTAssertEqual(model.conversation?.messages.last?.error, "额度不足。5 小时额度不足，也可以升级套餐")
        XCTAssertEqual(model.conversation?.title, "写一篇长文")
        XCTAssertNotNil(model.errorNotice)
    }

    func testStoppingClosesTheRequestAndKeepsTheText() async throws {
        let model = try await fixture(allowed: ["claude-haiku-5-5"])
        await model.chooseModel(try XCTUnwrap(model.models.first { $0.model == "claude-haiku-5-5" }))
        TestURLProtocol.install { request in
            if request.url?.path == "/tochat/title" { return try .json(["title": "标题"]) }
            return .stream([try fixtureDelta(text: "第一段"), try fixtureDelta(text: "第二段", finish: "stop"), "[DONE]"], delayNanoseconds: 700_000_000)
        }
        model.draft = "慢慢说"
        model.sendDraft()
        try await fixtureWaitUntil { model.conversation?.messages.last?.text == "第一段" }
        await model.stopGeneration()
        XCTAssertEqual(model.conversation?.messages.last?.status, .stopped)
        XCTAssertEqual(model.conversation?.messages.last?.text, "第一段")
    }

    func testAnthropicIsNamedBeforeTheFirstClaudeMessage() async throws {
        let model = try await fixture(allowed: ["claude-haiku-5-5"], consented: false)
        await model.chooseModel(try XCTUnwrap(model.models.first { $0.model == "claude-haiku-5-5" }))
        TestURLProtocol.install { request in XCTFail("Nothing may be sent before consent: \(request.url?.path ?? "")"); return try .json([:] as [String: Any]) }
        model.draft = "你好"
        model.sendDraft()
        XCTAssertEqual(model.aiDataDisclosure?.providers, [.deepSeek, .anthropic])
        XCTAssertFalse(model.isGenerating)
    }

    func testMainlandEditionStaysOnDeepSeek() {
        XCTAssertEqual(OfficialChatPolicy.allowedIDs(for: .china), [OfficialChatPolicy.modelID])
        XCTAssertTrue(OfficialChatPolicy.allowedIDs(for: .global).isSuperset(of: OfficialChatPolicy.claudeIDs))
    }

    // MARK: fixtures

    private struct NoConsent: AIDataConsentStorage {
        func aiDataConsents(owner: String) -> Set<String> { [] }
        func setAIDataConsents(_ consents: Set<String>, owner: String) {}
    }

    /// An account on the overseas service, signed in, with the given Claude models open to its plan.
    private func fixture(allowed: [String], consented: Bool = true) async throws -> AppModel {
        TestURLProtocol.install { request in
            if request.url?.path.hasSuffix("/geo") == true || request.url?.query == "tora_startup=1" { return try .json(["country": "SG"]) }
            if request.url?.path == "/tochat/quota" { return try .json(Self.quota(allowed: allowed)) }
            if request.url?.path == "/mobile/official-models" { return try .json(["models": [] as [Any]]) }
            if let account = try fixtureAccountResponse(request) { return account }
            throw URLError(.unsupportedURL)
        }
        let dir = try fixtureTemporaryDirectory(); directories.append(dir)
        let store = try ConversationStore(url: dir.appending(path: "chat.sqlite3"))
        let prefs = ChatPreferences(defaults: MemoryDefaults(suiteName: nil)!)
        prefs.serviceURL = CoveyServiceEdition.defaultOrigin
        prefs.acceptedGlobalTransfer = true
        let consent: any AIDataConsentStorage = consented ? ApprovedAIConsentFixture() : NoConsent()
        let model = AppModel(preferences: prefs, credentials: MemoryCredentials(), client: TestURLProtocol.client(), store: store, regionalRouting: true, aiConsent: consent)
        await model.bootstrap()
        try await model.acceptSession(AuthSession(token: fixtureSessionToken, profile: fixtureProfile()), from: URL(string: CoveyServiceEdition.defaultOrigin)!)
        return model
    }

    nonisolated static let claude: [(String, String?)] = [("claude-haiku-5-5", nil), ("claude-sonnet-5-6", "pro"), ("claude-opus-5-6", "pro"), ("claude-fable-5-2", "max5")]

    nonisolated static func quota(allowed: [String], enabled: Bool = true) -> [String: Any] {
        let efforts = ["low", "medium", "high", "xhigh", "max"]
        let pool: [[String: Any]] = (claude + [("gpt-6.2-sol", nil)]).map { id, plan in
            ["id": id, "name": id, "provider": "anthropic", "context": 1_000_000, "maxOutput": 64000, "efforts": efforts, "input_modalities": ["text", "image"],
             "modes": ["chat", "work", "tocode"], "minimumPlan": plan as Any? ?? NSNull(), "rates": ["input": 280], "free": false, "allowed": allowed.contains(id)]
        }
        return ["models": [["id": "deepseek-flash", "name": "DeepSeek Flash", "efforts": ["low", "high", "max"], "enabled": true, "allowed": true, "minimumPlan": NSNull(), "modes": ["chat"], "input_modalities": ["text"]] as [String: Any]],
                "modelPool": ["enabled": enabled, "models": pool] as [String: Any]]
    }

    private static func catalog(allowed: [String], enabled: Bool = true) throws -> OfficialCatalog {
        try JSONDecoder().decode(OfficialCatalog.self, from: JSONSerialization.data(withJSONObject: quota(allowed: allowed, enabled: enabled)))
    }
}
