import AppIntents
import SwiftUI
import WidgetKit

/// Home Screen: a field to ask, and the camera and the microphone below it. On the Lock Screen it is the field alone.
struct EntryPanelWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.cogniticteam.covey.entry-panel", provider: EntryTimeline()) { _ in EntryPanel() }
            .configurationDisplayName("问 Covey")
            .description("直接提问、拍照或说话。")
            .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
            .contentMarginsDisabled()
    }
}

private struct EntryPanel: View {
    @Environment(\.widgetFamily) private var family

    var body: some View {
        Group {
            if family == .accessoryRectangular { LockScreenField() } else { HomeScreenPanel(wide: family == .systemMedium) }
        }
        .containerBackground(for: .widget) { Color("WidgetBackground") }
    }
}

private struct HomeScreenPanel: View {
    let wide: Bool

    var body: some View {
        VStack(spacing: 10) {
            Button(intent: OpenQuickEntryIntent(.ask)) {
                HStack(spacing: wide ? 10 : 8) {
                    QuickEntry.ask.icon.font(.system(size: wide ? 24 : 22)).widgetAccentable()
                    Text(wide ? "有问题，就问我" : "提问")
                        .font(.system(size: 17, weight: wide ? .regular : .medium))
                        .foregroundStyle(wide ? .secondary : .primary)
                        .lineLimit(1).minimumScaleFactor(0.7)
                    if wide { Spacer(minLength: 0) }
                }
                .padding(.horizontal, wide ? 18 : 10)
                .entrySurface()
            }
            .accessibilityLabel(Text(QuickEntry.ask.label))
            HStack(spacing: 10) {
                action(.camera, title: "拍照")
                action(.voice, title: "语音")
            }
        }
        .buttonStyle(.plain)
        .foregroundStyle(.primary)
        .padding(14)
    }

    private func action(_ entry: QuickEntry, title: LocalizedStringKey) -> some View {
        Button(intent: OpenQuickEntryIntent(entry)) {
            HStack(spacing: 8) {
                entry.icon.font(.system(size: 20, weight: .medium)).widgetAccentable()
                if wide { Text(title).font(.system(size: 16, weight: .medium)).lineLimit(1).minimumScaleFactor(0.7) }
            }
            .padding(.horizontal, 8)
            .entrySurface()
        }
        .accessibilityLabel(Text(entry.label))
    }
}

private struct LockScreenField: View {
    var body: some View {
        Button(intent: OpenQuickEntryIntent(.ask)) {
            HStack(spacing: 8) {
                QuickEntry.ask.icon.font(.system(size: 22)).widgetAccentable()
                Text("问 Covey").font(.headline).lineLimit(1).minimumScaleFactor(0.7)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 14)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background { AccessoryWidgetBackground() }
            .clipShape(Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(QuickEntry.ask.label))
    }
}

private extension View {
    /// See-through, so it also reads where the system tints the widget or takes its background away.
    func entrySurface() -> some View {
        frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.primary.opacity(0.07), in: Capsule())
            .contentShape(Capsule())
    }
}
