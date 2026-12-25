import Foundation

/// Keeps a refused turn from poisoning the rest of a conversation.
///
/// The provider's content check reads the whole request, so a user message it once refused would be
/// refused again on every later request that carries it as history. The Covey safety check works the
/// same way when it blocks a message. Earlier refused turns are therefore left out of the context: the
/// refused user message and every reply to it. The turn being answered now is always kept, so the
/// latest message is still checked in full and a refused message is never sent on in a different form.
enum RefusedTurnContext {
    /// Finish reason of a reply the provider refused for content.
    static let contentFilter = "content_filter"
    /// Finish reason of a reply that the Covey safety check blocked before it reached a model.
    static let policyBlocked = "policy_blocked"

    static func isRefused(_ message: ChatMessage) -> Bool {
        message.role == .assistant && (message.finishReason == contentFilter || message.finishReason == policyBlocked)
    }

    /// The messages to send as context, without earlier turns that were refused.
    static func context(_ messages: [ChatMessage]) -> [ChatMessage] {
        guard let current = messages.lastIndex(where: { $0.role == .user }) else { return messages }
        var kept: [ChatMessage] = []
        var turn: [ChatMessage] = []
        func close() {
            let refused = turn.first?.role == .user && turn.contains(where: isRefused)
            if !refused { kept.append(contentsOf: turn) }
            turn = []
        }
        for (index, message) in messages.enumerated() {
            if index == current { close(); kept.append(contentsOf: messages[index...]); return kept }
            if message.role == .user { close() }
            turn.append(message)
        }
        close()
        return kept
    }
}
