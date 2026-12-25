import Combine
import Foundation

/// Carries a request from system search, a notification, Siri or Shortcuts to the root view,
/// which acts on it once start-up and sign-in are done.
@MainActor
final class ConversationOpenRouter: ObservableObject {
    static let shared = ConversationOpenRouter()
    struct Request: Identifiable {
        enum Action: Equatable { case open(UUID), newConversation, draft(String) }
        let id = UUID()
        let createdAt = Date()
        let owner: String
        let action: Action
    }
    @Published var request: Request?
    func enqueue(_ conversation: UUID, owner: String) {
        enqueue(.open(conversation), owner: owner)
    }
    func enqueue(_ action: Request.Action, owner: String) {
        request = Request(owner: owner, action: action)
    }
}
