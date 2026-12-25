import Foundation

/// What the finished-reply notification needs to know about a reply in progress.
struct GenerationContext: Equatable, Sendable {
    let conversationID: UUID
    let title: String
}

enum GenerationOutcome: Equatable, Sendable {
    case complete, stopped, failed

    init(status: MessageStatus?) {
        switch status {
        case .complete: self = .complete
        case .stopped: self = .stopped
        default: self = .failed
        }
    }
}

@MainActor
protocol GenerationLifecycle: AnyObject {
    /// `suspending` is called when the system is about to stop the app in the background.
    func begin(id: UUID, context: GenerationContext, suspending: @escaping @MainActor () -> Void)
    /// `title` is the conversation title now: it is often written while the first reply is still coming in.
    func finish(id: UUID, outcome: GenerationOutcome, title: String, text: String)
    func updateHistory(_ rows: [ConversationSummary], owner: String?)
}
@MainActor
final class EmptyGenerationLifecycle: GenerationLifecycle {
    func begin(id: UUID, context: GenerationContext, suspending: @escaping @MainActor () -> Void) {}
    func finish(id: UUID, outcome: GenerationOutcome, title: String, text: String) {}
    func updateHistory(_ rows: [ConversationSummary], owner: String?) {}
}
