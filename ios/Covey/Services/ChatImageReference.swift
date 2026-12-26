import Foundation

enum ChatImageReference: Identifiable, Equatable, Sendable {
    case generated(UUID)
    case attachment(ChatAttachment)
    /// Kept by the Covey service; see docs/image-generation/protocol-v1.md.
    case remote(RemoteImage)
    /// From an image search; its links work for a few days.
    case found(FoundImage)

    var id: String {
        switch self {
        case .generated(let id): "generated-" + id.uuidString
        case .attachment(let item): "attachment-" + item.id.uuidString
        case .remote(let image): "remote-" + image.id
        case .found(let image): "found-" + image.id
        }
    }
}
