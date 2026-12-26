import SwiftUI

/// Something to do to one conversation that first needs a name or a yes.
enum ConversationAction: Equatable {
    case rename(UUID, String), share(UUID, String), delete(UUID, String)

    var id: UUID {
        switch self { case let .rename(id, _), let .share(id, _), let .delete(id, _): id }
    }
    var title: String {
        switch self { case let .rename(_, title), let .share(_, title), let .delete(_, title): title }
    }
}

extension View {
    func conversationActions(_ action: Binding<ConversationAction?>) -> some View { modifier(ConversationActionDialogs(action: action)) }
}

private struct ConversationActionDialogs: ViewModifier {
    @EnvironmentObject private var model: AppModel
    @Binding var action: ConversationAction?
    @State private var name = ""
    @State private var sharedLink: ShareLinkRecord?

    private func shows(_ matches: @escaping (ConversationAction) -> Bool) -> Binding<Bool> {
        Binding(get: { action.map(matches) ?? false }, set: { if !$0 { action = nil } })
    }

    func body(content: Content) -> some View {
        content
            .onChange(of: action) { _, action in if case let .rename(_, title) = action { name = title } }
            .alert(L10n.text("重命名对话"), isPresented: shows { if case .rename = $0 { true } else { false } }, presenting: action) { item in
                TextField(L10n.text("对话名称"), text: $name)
                    .onChange(of: name) { _, text in if text.count > 80 { name = String(text.prefix(80)) } }
                Button(L10n.text("取消"), role: .cancel) {}
                Button(L10n.text("保存")) {
                    let owner = model.owner, title = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
                    Task { if owner == model.owner { await model.renameConversation(item.id, title: title) } }
                }
                .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            .confirmationDialog(L10n.text("分享这段对话？"), isPresented: shows { if case .share = $0 { true } else { false } },
                                titleVisibility: .visible, presenting: action) { item in
                Button(L10n.text("创建只读链接")) {
                    let owner = model.owner
                    Task {
                        do {
                            let link = try await model.createShareLink(for: item.id)
                            guard owner == model.owner else { return }
                            UIPasteboard.general.string = link.url
                            sharedLink = link
                        } catch { if !(error is CancellationError) { model.show(error) } }
                    }
                }
                Button(L10n.text("取消"), role: .cancel) {}
            } message: { _ in
                Text(L10n.text("会生成一个网页链接，拿到链接的人无需登录就能查看此刻的文字对话。思考过程、附件不会分享，疑似密钥会被遮盖。可随时在 设置 → 数据与隐私 中撤销。"))
            }
            .confirmationDialog(L10n.text("删除这段对话？"), isPresented: shows { if case .delete = $0 { true } else { false } },
                                titleVisibility: .visible, presenting: action) { item in
                Button(L10n.text("删除"), role: .destructive) {
                    CoveyHaptics.play(.deleted)
                    let owner = model.owner
                    Task { if owner == model.owner { await model.deleteConversation(item.id) } }
                }
                Button(L10n.text("取消"), role: .cancel) {}
            } message: { item in
                Text(L10n.text("「\(item.title)」将从此设备删除，无法撤销。\(model.generatingConversationID == item.id ? L10n.text("正在生成的回答也会停止。") : "")"))
            }
            .sheet(item: $sharedLink) { link in
                ActivityShareView(items: [URL(string: link.url) ?? link.url])
                    .presentationDetents([.medium, .large])
            }
    }
}
