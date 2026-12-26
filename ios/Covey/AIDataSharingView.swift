import SwiftUI

/// "第三方 AI 数据授权": every company, what it receives, when it was agreed to, and a switch for each.
struct AIDataSharingView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        let entries = model.aiDataSharing
        SettingsPage {
            SettingsGroup(footer: L10n.text("关闭后不再向该服务发送新内容，需要它的功能会在使用前再次询问。已发送的内容由对方按其隐私政策处理。")) {
                ForEach(entries) { entry in
                    if entry.id != entries.first?.id { SettingsDivider() }
                    row(entry)
                }
            }
            SettingsGroup {
                if !entries.allSatisfy(\.isAllowed) {
                    Button { model.setAIDataSharing(true) } label: {
                        SettingsRow(icon: "checkmark.circle", title: L10n.text("同意全部"), showsChevron: false)
                    }
                    .accessibilityIdentifier("ai-data-sharing-allow")
                    SettingsDivider()
                }
                if entries.contains(where: { $0.granted > 0 }) {
                    Button { model.setAIDataSharing(false) } label: {
                        SettingsRow(icon: "xmark.circle", title: L10n.text("撤回全部授权"), showsChevron: false, isDestructive: true)
                    }
                    .accessibilityIdentifier("ai-data-sharing-decline")
                    SettingsDivider()
                }
                Link(destination: SettingsLinks.privacy) {
                    SettingsRow(icon: "doc.text", title: L10n.text("隐私政策"), accessory: "arrow.up.right")
                }
            }
        }
        .navigationTitle(L10n.text("第三方 AI 数据授权"))
        .navigationBarTitleDisplayMode(.inline)
        .disabled(!model.canUseAccount)
    }

    private func row(_ entry: AIDataSharingEntry) -> some View {
        Toggle(isOn: Binding(get: { entry.isAllowed }, set: { model.setAIDataSharing($0, with: entry.provider) })) {
            HStack(alignment: .top, spacing: 12) {
                AIProviderIcon(provider: entry.provider).frame(width: 24, height: 24).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(entry.provider.title).font(.body)
                    ForEach(entry.recipients, id: \.id) { recipient in
                        Text(recipient.explanation).font(.footnote).foregroundStyle(CoveyColor.settingsSecondary)
                    }
                    Text(status(entry)).font(.footnote).foregroundStyle(CoveyColor.settingsSecondary).padding(.top, 2)
                }
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .toggleStyle(TopSwitchStyle())
        .tint(.green)
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .accessibilityIdentifier("ai-data-sharing-" + entry.provider.title)
    }

    private func status(_ entry: AIDataSharingEntry) -> String {
        if entry.granted == 0 { return L10n.text("未授权") }
        if !entry.isAllowed { return L10n.text("部分授权") }
        guard let date = entry.date else { return L10n.text("已授权") }
        return L10n.text("\(date.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, locale: L10n.locale)))同意")
    }
}

/// The switch sits beside the company's name; centred, it would hang in the middle of a long list.
private struct TopSwitchStyle: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .top, spacing: 12) {
            configuration.label.frame(maxWidth: .infinity, alignment: .leading).accessibilityHidden(true)
            Toggle(configuration).toggleStyle(.switch).labelsHidden()
        }
    }
}
