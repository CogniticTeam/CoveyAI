import AppIntents
import SwiftUI
import WidgetKit

struct AskLockScreenWidget: Widget {
    var body: some WidgetConfiguration { LockScreenButton.configuration(.ask, description: "打开 Covey 并开始提问。") }
}

struct CameraLockScreenWidget: Widget {
    var body: some WidgetConfiguration { LockScreenButton.configuration(.camera, description: "打开相机，拍一张照片来提问。") }
}

struct VoiceLockScreenWidget: Widget {
    var body: some WidgetConfiguration { LockScreenButton.configuration(.voice, description: "打开 Covey，直接说出问题。") }
}

private struct LockScreenButton: View {
    let entry: QuickEntry

    var body: some View {
        Button(intent: OpenQuickEntryIntent(entry)) {
            ZStack {
                AccessoryWidgetBackground()
                entry.icon.font(.system(size: entry == .ask ? 30 : 23, weight: .medium)).widgetAccentable()
            }
            .clipShape(Circle())
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(entry.label))
        .containerBackground(for: .widget) { Color.clear }
    }

    static func configuration(_ entry: QuickEntry, description: LocalizedStringResource) -> some WidgetConfiguration {
        StaticConfiguration(kind: "com.cogniticteam.covey.lock-" + entry.rawValue, provider: EntryTimeline()) { _ in LockScreenButton(entry: entry) }
            .configurationDisplayName(entry.label)
            .description(description)
            .supportedFamilies([.accessoryCircular])
    }
}
