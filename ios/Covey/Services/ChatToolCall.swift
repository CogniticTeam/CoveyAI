import Foundation

/// Puts the pieces of streamed tool calls together.
struct ToolCallAssembler {
    private var parts: [(index: Int, id: String, name: String, arguments: String)] = []
    static let maximumArguments = 64 * 1024

    mutating func add(index: Int?, id: String?, name: String?, arguments: String?) throws {
        let index = index ?? parts.last?.index ?? 0
        let position: Int
        if let known = parts.firstIndex(where: { $0.index == index }) { position = known }
        else {
            guard parts.count < 8 else { throw ChatError.malformedResponse("") }
            parts.append((index, "", "", "")); position = parts.count - 1
        }
        if let id, !id.isEmpty { parts[position].id = id }
        if let name, !name.isEmpty { parts[position].name = name }
        parts[position].arguments += arguments ?? ""
        guard parts[position].arguments.utf8.count <= Self.maximumArguments else { throw ChatError.malformedResponse("") }
    }

    func finish() throws -> [ChatToolCall] {
        try parts.map { part in
            guard !part.id.isEmpty, part.name == ChatToolCall.image else {
                throw ChatError.invalidResponse(L10n.text("此聊天接口返回了未启用的工具调用。请检查模型配置。"))
            }
            return ChatToolCall(id: part.id, name: part.name, arguments: part.arguments)
        }
    }
}

struct ChatToolCall: Codable, Equatable, Sendable {
    static let image = "covey_image"
    let id: String
    let name: String
    let arguments: String
    func chatValue() -> JSONValue {
        .object(["id": .string(id), "type": .string("function"), "function": .object(["name": .string(name), "arguments": .string(arguments)])])
    }
}
