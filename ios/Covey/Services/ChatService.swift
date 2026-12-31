import Foundation

struct ChatService: Sendable {
    let client: HTTPClient

    func stream(model: ChatModel, credential: String?, messages: [WireMessage], effort: String?,
                messageID: String = UUID().uuidString, requestID: String = UUID().uuidString,
                deepSeek: DeepSeekChatOptions? = nil, officialBaseURL: URL? = nil, thinking: Bool? = nil,
                mobileModelGrant: String? = nil, nativeWebSearch: Bool = false, imageTools: Bool = false,
                task: ReplyTaskOptions? = nil) -> AsyncThrowingStream<ChatEvent, Error> {
        // A reply read on after a long absence arrives all at once; nothing of it may be dropped.
        AsyncThrowingStream(bufferingPolicy: task == nil ? .bufferingOldest(256) : .unbounded) { continuation in
            let task = Task {
                do {
                    guard model.allowed, !model.isRetiredDoubao, !model.isGPTModel else { throw ChatError.noModel }
                    let url: URL
                    var headers: [String: String] = [:]
                    if model.source == .official {
                        guard OfficialChatPolicy.isOfficial(model.model) else { throw ChatError.noModel }
                        guard let credential, !credential.isEmpty else { throw ChatError.invalidResponse(L10n.text("登录凭据无效，请重新登录。")) }
                        if OfficialChatPolicy.usesGateway(model.model) {
                            // Official chat goes through the Covey gateway with the session token.
                            guard let officialBaseURL else { throw ChatError.noModel }
                            url = DeepSeekEndpoint.chat(officialBaseURL)
                            headers = ["x-tochat-mode": "chat", "x-tochat-message-id": messageID, "x-tochat-request-id": requestID,
                                       // The gateway writes the "allowance used up" text in the app's language.
                                       "Accept-Language": L10n.language.localeIdentifier.replacingOccurrences(of: "_", with: "-")]
                            // The gateway adds the image tool itself; nothing is declared here.
                            if imageTools { headers["x-covey-image-tools"] = "1" }
                        } else {
                            guard let officialBaseURL, let edition = CoveyServiceEdition.officialEdition(for: officialBaseURL.absoluteString),
                                  OfficialChatPolicy.allows(model.model, for: edition),
                                  let mobileModelGrant, !mobileModelGrant.isEmpty else { throw ChatError.noModel }
                            url = officialBaseURL.appending(path: "mobile/official-models/chat/completions")
                            headers = ["x-tochat-mode": "chat", "x-tochat-message-id": messageID, "x-tochat-request-id": requestID,
                                       "x-tora-ios-model-grant": mobileModelGrant]
                            if model.model.hasPrefix("gpt-") {
                                // Keep small SSE deltas out of intermediary compression buffers.
                                headers["Accept-Encoding"] = "identity"
                            }
                        }
                    } else {
                        guard let base = model.baseURL else { throw ChatError.invalidURL }
                        url = try HTTPClient.httpsURL(base).appending(path: "chat/completions")
                    }
                    guard effort == nil || model.efforts.contains(effort!) else { throw ChatError.invalidResponse(L10n.text("所选模型不支持这个思考强度。")) }
                    func emit(_ event: ChatEvent) throws {
                        switch continuation.yield(event) {
                        case .dropped: throw ChatError.invalidResponse(L10n.text("响应接收超限，请重试。"))
                        case .terminated: throw CancellationError()
                        case .enqueued: break
                        @unknown default: throw CancellationError()
                        }
                    }
                    let options = model.supportsDeepSeekFeatures ? (deepSeek ?? DeepSeekChatOptions()) : nil
                    let request = CompletionRequest(model: model.model, messages: messages,
                                                    reasoning_effort: options?.thinking == false ? nil : effort,
                                                    // A model of the person's own keeps its provider's limit, as on Desktop.
                                                    maxTokens: model.source == .official ? OfficialChatPolicy.maxOutput(for: model.model) : nil,
                                                    options: options, nativeWebSearch: nativeWebSearch,
                                                    // From the model this very request goes to, not from what a chat last used.
                                                    identity: ModelIdentity.forRequest(to: model))
                    let body = try JSONEncoder().encode(request)
                    var latestUsage: ChatTokenUsage?
                    var searchTracker = DeepSeekSearchTracker()
                    var finishReason: String?
                    var ended = false
                    var hasContent = false
                    var filtered = false
                    var calls = ToolCallAssembler()
                    let limit = options == nil && !model.isOfficialClaude ? 1_048_576 : 3 * 1_048_576
                    let sent = headers
                    let plain: @Sendable () -> AsyncThrowingStream<String, Error> = { [client] in
                        client.events(at: url, token: credential, body: body, headers: sent, maxEventBytes: limit)
                    }
                    let payloads: AsyncThrowingStream<String, Error>
                    if let task, let credential, let officialBaseURL, model.source == .official, OfficialChatPolicy.usesGateway(model.model) {
                        // The service writes the reply to the end whether or not the app stays to read it.
                        payloads = ReplyTaskService(client: client).payloads(origin: officialBaseURL, token: credential, task: task, body: body,
                                                                            headers: sent, maxEventBytes: limit, plain: plain)
                    } else {
                        payloads = plain()
                    }
                    for try await payload in payloads {
                        try Task.checkCancellation()
                        if payload.trimmingCharacters(in: .whitespacesAndNewlines) == "[DONE]" {
                            ended = true
                            break
                        }
                        if payload.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { continue }
                        let chunk: CompletionChunk
                        do { chunk = try JSONDecoder().decode(CompletionChunk.self, from: Data(payload.utf8)) }
                        catch { throw ChatError.malformedResponse(L10n.text("模型返回了无法解析的流式数据，已保留此前内容。")) }
                        if let usage = chunk.usage?.value { latestUsage = usage }
                        if let progress = chunk.search_progress { try emit(.searchProgress(progress)) }
                        if chunk.reasoning_done == true { try emit(.reasoningComplete) }
                        // Signed thinking, which Claude wants back together with the result of its call.
                        if imageTools, let items = chunk.tora_response_items, !items.isEmpty { try emit(.providerContext(items)) }
                        if let error = chunk.error {
                            var message = String((error.message ?? L10n.text("模型返回错误，请稍后重试。")).prefix(500))
                            if let credential, !credential.isEmpty { message = message.replacingOccurrences(of: credential, with: L10n.text("[已隐藏]")) }
                            throw ChatError.upstream(message)
                        }
                        if let stop = chunk.covey_stop {
                            // The allowance ran out during this reply. What has arrived is kept.
                            throw ChatError.http(429, stop.code ?? "model_pool_exhausted", String((stop.detail ?? "").prefix(500)))
                        }
                        for choice in chunk.choices ?? [] where choice.index == nil || choice.index == 0 {
                            if let tool = choice.server_tool_event {
                                if tool.type == "step_reasoning_done" { try emit(.reasoningComplete) }
                                if let progress = searchTracker.consume(type: tool.type, step: tool.step, call: tool.call) { try emit(.searchProgress(progress)) }
                            }
                            if choice.finish_reason == "content_filter" { filtered = true; finishReason = "content_filter"; try emit(.refused); continue }
                            if filtered { continue }
                            if let tools = choice.delta?.tool_calls, !tools.isEmpty, imageTools {
                                for tool in tools { try calls.add(index: tool.index, id: tool.id, name: tool.function?.name, arguments: tool.function?.arguments) }
                            } else if let tools = choice.delta?.tool_calls, !tools.isEmpty {
                                throw ChatError.invalidResponse(L10n.text("此聊天接口返回了未启用的工具调用。请检查模型配置。"))
                            }
                            if let text = choice.delta?.reasoning_content, !text.isEmpty { try emit(.reasoning(text)) }
                            if let text = choice.delta?.content, !text.isEmpty {
                                hasContent = true
                                try emit(.text(text))
                            }
                            if let tools = choice.delta?.server_tool_calls, tools.count > 256 { throw ChatError.invalidResponse(L10n.text("联网工具返回内容过多。")) }
                            if choice.delta?.annotations != nil || choice.delta?.server_tool_calls != nil {
                                let citations = (choice.delta?.annotations ?? []).prefix(100).compactMap { annotation -> ChatCitation? in
                                    guard annotation.type == "url_citation", let c = annotation.url_citation, let url = c.url else { return nil }
                                    let citation = ChatCitation(url: url, title: c.title ?? url, startIndex: c.start_index ?? 0, endIndex: c.end_index ?? 0)
                                    return citation.safeURL == nil ? nil : citation
                                }
                                try emit(.sources(citations, choice.delta?.server_tool_calls ?? []))
                            }
                            if let title = choice.delta?.title, !title.isEmpty { try emit(.title(title)) }
                            if let reason = choice.finish_reason { finishReason = reason }
                        }
                    }
                    try Task.checkCancellation()
                    guard ended || finishReason != nil else { throw ChatError.interrupted }
                    let requested = filtered ? [] : try calls.finish()
                    guard hasContent || !requested.isEmpty || messages.contains(where: { $0.role == .tool }) || finishReason == "content_filter" else { throw ChatError.invalidResponse(L10n.text("模型未返回正文，请检查模型配置或重试。")) }
                    if let usage = latestUsage { try emit(.usage(usage)) }
                    for call in requested { try emit(.toolCall(call)) }
                    try emit(.finished(finishReason))
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}

extension ChatService {
    /// Names a chat from its first message. DeepSeek does this inside its reply; for Claude the service has its own free call.
    func title(for text: String, origin: URL, token: String) async throws -> String {
        struct Input: Encodable { let model: String; let userText: String; let language: String? }
        struct Answer: Decodable { let title: String }
        // The service refuses a language it has no name for; without one it writes the title in the language of the message.
        let input = Input(model: OfficialChatPolicy.modelID, userText: String(text.prefix(400)),
                          language: L10n.language.localeIdentifier.replacingOccurrences(of: "_", with: "-"))
        let answer: Answer = try await client.json(at: origin.appending(path: "tochat/title"), method: "POST", token: token, body: JSONEncoder().encode(input))
        return answer.title
    }
}

private struct CompletionRequest: Encodable {
    let model: String
    let messages: [WireMessage]
    let reasoning_effort: String?
    let maxTokens: Int?
    let options: DeepSeekChatOptions?
    let nativeWebSearch: Bool
    let identity: String?
    enum Keys: String, CodingKey { case model, messages, stream, stream_options, max_tokens, reasoning_effort, thinking, tools, safety_check, title, web_search_options, tool_choice }
    struct Thinking: Encodable { let type: String }
    struct Safety: Encodable { let level = "high" }
    struct Flag: Encodable { let enabled = true }
    struct Tool: Encodable { let type: String }
    struct Reminder: Encodable { let role = "latest_reminder"; let content: String }
    struct SystemMessage: Encodable { let role = "system"; let content: String }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        try c.encode(model, forKey: .model)
        try c.encode(true, forKey: .stream)
        try c.encode(["include_usage": true], forKey: .stream_options)
        try c.encodeIfPresent(maxTokens, forKey: .max_tokens)
        try c.encodeIfPresent(reasoning_effort, forKey: .reasoning_effort)
        var rows = c.nestedUnkeyedContainer(forKey: .messages)
        try rows.encode(SystemMessage(content: CoveyPrompt.render(webSearch: options?.search == true || nativeWebSearch, providedSearchResults: messages.contains(where: \.hasWebContext), personalContext: messages.compactMap(\.personalPrompt).first, memory: messages.compactMap(\.memoryNotes).first, identity: identity, voice: messages.contains(where: \.answeredByVoice))))
        for message in messages {
            if options != nil, message.role == .user, let reminder = message.latestReminder { try rows.encode(Reminder(content: reminder)) }
            try rows.encode(message)
        }
        var tools: [JSONValue] = []
        if nativeWebSearch { tools.append(.object(["type": .string("web_search")])) }
        if let options {
            try c.encode(Thinking(type: options.thinking ? "enabled" : "disabled"), forKey: .thinking)
            try c.encode(Safety(), forKey: .safety_check)
            if options.search { tools += [.object(["type": .string("deepseek_web_search")]), .object(["type": .string("deepseek_read_url")])] }
            if options.generateTitle { try c.encode(Flag(), forKey: .title) }
        }
        if !tools.isEmpty {
            try c.encode(tools, forKey: .tools)
            try c.encode("auto", forKey: .tool_choice)
        }
    }
}

private struct CompletionChunk: Decodable {
    struct Usage: Decodable {
        let prompt_tokens: Int?
        let completion_tokens: Int?
        let input_tokens: Int?
        let output_tokens: Int?
        var value: ChatTokenUsage? {
            guard let input = prompt_tokens ?? input_tokens, let output = completion_tokens ?? output_tokens,
                  (0...100_000_000).contains(input), (0...100_000_000).contains(output) else { return nil }
            return ChatTokenUsage(inputTokens: input, outputTokens: output)
        }
    }
    let usage: Usage?
    let choices: [Choice]?
    let error: Failure?
    let search_progress: SearchProgress?
    let reasoning_done: Bool?
    let covey_stop: Stop?
    let tora_response_items: [JSONValue]?

    struct Failure: Decodable { let message: String? }
    struct Stop: Decodable { let code: String?; let detail: String? }
    struct Choice: Decodable {
        let index: Int?
        let delta: Delta?
        let finish_reason: String?
        let server_tool_event: ToolEvent?
    }
    struct ToolEvent: Decodable { let type: String; let step: Int?; let call: JSONValue? }
    struct Delta: Decodable {
        let content: String?
        let reasoning_content: String?
        let tool_calls: [ToolCall]?
        let server_tool_calls: [JSONValue]?
        let annotations: [Annotation]?
        let title: String?
    }
    struct Annotation: Decodable {
        let type: String?
        let url_citation: Citation?
        struct Citation: Decodable { let url: String?; let title: String?; let start_index: Int?; let end_index: Int? }
    }
    struct ToolCall: Decodable {
        let index: Int?; let id: String?; let function: Function?
        struct Function: Decodable { let name: String?; let arguments: String? }
    }
}
