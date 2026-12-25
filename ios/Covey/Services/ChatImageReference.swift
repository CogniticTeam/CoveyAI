import Foundation

enum ChatImageReference: Identifiable, Equatable, Sendable {
    case generated(UUID)
    case attachment(ChatAttachment)
    /// Kept by the Covey service; see docs/image-generation/protocol-v1.md.
    case remote(RemoteImage)

    var id: String {
        switch self {
        case .generated(let id): "generated-" + id.uuidString
        case .attachment(let item): "attachment-" + item.id.uuidString
        case .remote(let image): "remote-" + image.id
        }
    }
}
