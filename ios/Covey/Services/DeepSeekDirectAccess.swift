import Foundation

/// Official DeepSeek features go through the Covey server with the user's session; the DeepSeek key never
/// leaves the server. Chat uses the metered /tochat gateway (thinking counts, plan limits), the tools a proxy.
enum DeepSeekEndpoint {
    static func chat(_ origin: URL) -> URL { origin.appending(path: "tochat/v1/chat/completions") }
    static func asr(_ origin: URL) -> URL { origin.appending(path: "tochat/deepseek/proxy/v1/tools/asr") }
    static func tts(_ origin: URL) -> URL { origin.appending(path: "tochat/deepseek/proxy/v1/tools/tts") }
    static func search(_ origin: URL) -> URL { origin.appending(path: "tochat/deepseek/proxy/v1/tools/search") }
    static func files(_ origin: URL) -> URL { origin.appending(path: "tochat/deepseek/proxy/files") }

    /// A failed proxy call: an expired session asks for sign-in, a server answer keeps its own message.
    static func failure(_ response: HTTPURLResponse, data: Data, fallback: String) -> ChatError {
        if response.statusCode == 401 { return .http(401, nil, L10n.text("登录已过期，请重新登录。")) }
        let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        if let detail = object?["detail"] as? String, !detail.isEmpty {
            return .http(response.statusCode, object?["code"] as? String, String(detail.prefix(500)))
        }
        return .http(response.statusCode, nil, fallback)
    }
}
