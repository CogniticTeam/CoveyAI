import Foundation

/// One of the voices the service offers. There are no others: it refuses every other id. Names are the same in every language.
struct BreezeVoice: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let name: String
    let gender: String?
}

/// `/tochat/voice/v1`: reading aloud with Breeze. It counts toward the shared allowance; DeepSeek's voice does not.
struct BreezeVoiceService: Sendable {
    let client: HTTPClient
    let origin: URL
    let token: String

    private struct Capabilities: Decodable { let enabled: Bool; let allowed: Bool?; let voices: [BreezeVoice]? }

    /// The voices this account can use; none while the service is switched off. A server from before it answers 404.
    func voices() async throws -> [BreezeVoice] {
        let result = try await client.response(at: address("capabilities"), token: token, headers: headers, rejectRedirects: true)
        if result.response.statusCode == 404 { return [] }
        guard (200..<300).contains(result.response.statusCode) else { throw failure(result.response, result.data) }
        let value = try JSONDecoder().decode(Capabilities.self, from: result.data)
        return value.enabled && value.allowed != false ? value.voices ?? [] : []
    }

    func sample(_ voice: BreezeVoice) async throws -> Data {
        let result = try await client.response(at: address("voices/\(voice.id)/sample"), token: token, headers: headers,
                                               maxBytes: 20 * 1024 * 1024, rejectRedirects: true)
        guard (200..<300).contains(result.response.statusCode) else { throw failure(result.response, result.data) }
        return result.data
    }

    /// The same samples DeepSeek sends: signed 16-bit mono at 24 kHz, in small pieces.
    func streamPCM(_ text: String, voice: BreezeVoice, receive: @escaping @MainActor @Sendable (Data) async throws -> Void) async throws {
        struct Body: Encodable { let voiceId: String; let text: String; let format = "pcm" }
        let result = try await client.bytes(at: address("speech"), method: "POST", token: token, body: try JSONEncoder().encode(Body(voiceId: voice.id, text: text)),
                                            headers: headers, timeout: 190, rejectRedirects: true)
        defer { result.bytes.task.cancel() }
        guard (200..<300).contains(result.response.statusCode) else {
            var data = Data()
            for try await byte in result.bytes { data.append(byte); if data.count >= 16_384 { break } }
            throw failure(result.response, data)
        }
        guard result.response.value(forHTTPHeaderField: "Content-Type")?.lowercased().hasPrefix("audio/pcm") == true else {
            throw ChatError.invalidResponse(L10n.text("语音响应不完整，请重试。"))
        }
        var buffer = Data(), total = 0
        for try await byte in result.bytes {
            try Task.checkCancellation()
            total += 1
            guard total <= 64 * 1024 * 1024 else { throw ChatError.invalidResponse(L10n.text("语音响应不完整，请重试。")) }
            buffer.append(byte)
            if buffer.count == 8192 { try await receive(buffer); buffer.removeAll(keepingCapacity: true) }
        }
        guard total > 0, buffer.count % 2 == 0 else { throw ChatError.invalidResponse(L10n.text("语音响应不完整，请重试。")) }
        if !buffer.isEmpty { try await receive(buffer) }
    }

    private func address(_ path: String) -> URL { origin.appending(path: "tochat/voice/v1/" + path) }
    private var headers: [String: String] { ["Accept-Language": L10n.language.localeIdentifier.replacingOccurrences(of: "_", with: "-")] }
    private func failure(_ response: HTTPURLResponse, _ data: Data) -> ChatError {
        DeepSeekEndpoint.failure(response, data: data, fallback: L10n.text("语音服务暂不可用，请稍后重试。"))
    }
}
