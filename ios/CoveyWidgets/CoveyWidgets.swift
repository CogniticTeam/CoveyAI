import SwiftUI
import WidgetKit

@main
struct CoveyWidgets: WidgetBundle {
    var body: some Widget {
        EntryPanelWidget()
        AskLockScreenWidget()
        CameraLockScreenWidget()
        VoiceLockScreenWidget()
        AskControl()
        CameraControl()
        VoiceControl()
    }
}

/// Nothing here changes and nothing here is private: the widgets are buttons and never show a conversation.
struct EntryTimeline: TimelineProvider {
    struct Entry: TimelineEntry { let date: Date }
    func placeholder(in context: Context) -> Entry { Entry(date: .now) }
    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) { completion(Entry(date: .now)) }
    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        completion(Timeline(entries: [Entry(date: .now)], policy: .never))
    }
}

extension QuickEntry {
    var label: LocalizedStringResource {
        switch self {
        case .ask: "问 Covey"
        case .camera: "拍照提问"
        case .voice: "语音提问"
        }
    }
    var icon: Image {
        switch self {
        case .ask: Image("covey.mark")
        case .camera: Image(systemName: "camera")
        case .voice: Image(systemName: "mic")
        }
    }
}
