import AppIntents
import Combine
import Foundation

/// The ways into Covey from the Home Screen, the Lock Screen and Control Center.
/// Compiled into the app and the widget extension: the widgets draw the buttons, the app does what they ask for.
enum QuickEntry: String, AppEnum, CaseIterable {
    case ask, camera, voice

    static var typeDisplayRepresentation: TypeDisplayRepresentation = "快捷入口"
    static var caseDisplayRepresentations: [QuickEntry: DisplayRepresentation] = [
        .ask: "提问",
        .camera: "拍照提问",
        .voice: "语音提问",
    ]
}

/// Brings Covey forward and hands over what was tapped. An intent and not a link, because any web page can open a link,
/// and none may switch the microphone or the camera on.
struct OpenQuickEntryIntent: AppIntent {
    static var title: LocalizedStringResource = "打开 Covey 快捷入口"
    /// iOS 18 reads the first, iOS 26 the second.
    static var openAppWhenRun: Bool { true }
    @available(iOS 26.0, *) static var supportedModes: IntentModes { .foreground }
    // The Shortcuts app has "Ask Covey" and "New Chat" already.
    static var isDiscoverable: Bool { false }

    @Parameter(title: "快捷入口") var entry: QuickEntry

    init() {}
    init(_ entry: QuickEntry) { self.entry = entry }

    @MainActor func perform() async throws -> some IntentResult {
        QuickEntryRouter.shared.enqueue(entry)
        return .result()
    }
}

/// Keeps what was tapped until start-up is done and the chat can take it.
@MainActor
final class QuickEntryRouter: ObservableObject {
    static let shared = QuickEntryRouter()
    struct Request: Identifiable, Equatable {
        let id = UUID()
        let createdAt = Date()
        let entry: QuickEntry
        /// A camera or microphone that comes on long after the tap would be a surprise: signing in may take a while.
        var isFresh: Bool { Date().timeIntervalSince(createdAt) < 60 }
    }

    @Published private(set) var request: Request?
    /// Entries the open chat page should carry out now.
    let deliveries = PassthroughSubject<QuickEntry, Never>()

    func enqueue(_ entry: QuickEntry) { request = Request(entry: entry) }

    func discard(_ handled: Request) { if request?.id == handled.id { request = nil } }

    func deliver(_ ready: Request) {
        guard request?.id == ready.id else { return }
        request = nil
        deliveries.send(ready.entry)
    }
}
