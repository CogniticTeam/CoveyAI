import AppIntents
import SwiftUI

/// "通用": language, notifications and where Covey shows up outside the app.
struct GeneralSettingsView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.openURL) private var openURL
    @AppStorage(SystemSearch.enabledKey) private var systemSearch = true

    var body: some View {
        SettingsPage {
            SettingsGroup {
                Button {
                    CoveyHaptics.tap()
                    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                } label: {
                    SettingsRow(icon: "globe", title: L10n.text("语言"), value: model.language.nativeName)
                }
                .accessibilityIdentifier("app-language-settings")
                SettingsDivider()
                NotificationSettingsRow()
                SettingsDivider()
                NavigationLink { SiriSettingsView() } label: {
                    SettingsRow(icon: "mic", title: L10n.text("Siri 与快捷指令"))
                }
                .accessibilityIdentifier("settings-siri")
            }
            SettingsGroup(footer: L10n.text("搜索索引只保存在此设备上，关闭后删除。")) {
                SettingsToggleRow(icon: "magnifyingglass", title: L10n.text("在系统搜索中显示对话"), isOn: $systemSearch)
                    .accessibilityIdentifier("settings-system-search")
                    .onChange(of: systemSearch) { _, enabled in
                        if enabled { model.publishHistoryToSystem() } else { SystemSearchIndexer.shared.clear() }
                    }
            }
        }
        .navigationTitle(L10n.text("通用"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct SiriSettingsView: View {
    var body: some View {
        Form {
            Group {
                Section {
                    SiriTipView(intent: AskCoveyIntent())
                        .accessibilityIdentifier("settings-siri-tip")
                    ShortcutsLink()
                } footer: {
                    Text(L10n.text("内容会先放进输入框，确认后再发送。")).settingsCaption()
                }
            }
            .listRowBackground(CoveyColor.settingsCard)
        }
        .settingsList()
        .navigationTitle(L10n.text("Siri 与快捷指令"))
        .navigationBarTitleDisplayMode(.inline)
    }
}
