import SwiftUI
import UIKit

/// Settings → 分享的链接: the account's live read-only links; copy, open or revoke each.
struct ShareLinksView: View {
    @EnvironmentObject private var model: AppModel
    @State private var links: [ShareLinkRecord]?
    @State private var error: String?
    @State private var pendingRevoke: ShareLinkRecord?

    var body: some View {
        List {
            Group {
                Section {
                    if let links {
                        if links.isEmpty {
                            Text(L10n.text("还没有分享过对话。在对话列表中长按对话即可分享。")).foregroundStyle(.secondary)
                        }
                        ForEach(links) { link in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(link.title).lineLimit(2)
                                Text(L10n.text("\(link.createdAt.formatted(Date.FormatStyle(date: .abbreviated, time: .omitted, locale: L10n.locale))) · \(link.message_count) 条消息 · 查看 \(link.views ?? 0) 次"))
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                            .contextMenu {
                                Button(L10n.text("复制链接"), systemImage: "doc.on.doc") { UIPasteboard.general.string = link.url; model.banner = L10n.text("已复制链接") }
                                if let url = URL(string: link.url) { Link(destination: url) { Label(L10n.text("打开"), systemImage: "safari") } }
                                Button(L10n.text("撤销"), systemImage: "link.badge.plus", role: .destructive) { pendingRevoke = link }
                            }
                            .swipeActions { Button(L10n.text("撤销"), role: .destructive) { pendingRevoke = link } }
                            .accessibilityIdentifier("share-link-row")
                        }
                    } else if let error {
                        Text(error).foregroundStyle(.red)
                    } else {
                        SkeletonGroup {
                            VStack(alignment: .leading, spacing: 8) { SkeletonLine(width: 176, height: 16); SkeletonLine(width: 210, height: 11) }
                                .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 2)
                        }
                    }
                } footer: {
                    Text(L10n.text("任何拿到链接的人都能查看分享时的文字。撤销后链接失效，内容从服务器删除。")).settingsCaption()
                }
            }
            .listRowBackground(CoveyColor.settingsCard)
        }
        .settingsList()
        .navigationTitle(L10n.text("分享的链接"))
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
        .confirmationDialog(L10n.text("撤销这个链接？"), isPresented: Binding(get: { pendingRevoke != nil }, set: { if !$0 { pendingRevoke = nil } }),
                            titleVisibility: .visible, presenting: pendingRevoke) { link in
            Button(L10n.text("撤销"), role: .destructive) {
                Task {
                    do { try await model.revokeShareLink(link.id); await load(); model.banner = L10n.text("链接已撤销") }
                    catch { model.show(error) }
                }
            }
            Button(L10n.text("取消"), role: .cancel) {}
        } message: { _ in Text(L10n.text("撤销后，已经拿到链接的人也无法再查看。")) }
    }

    private func load() async {
        do { links = try await model.shareLinks(); error = nil }
        catch { if !AppErrorText.isCancellation(error) { self.error = AppErrorText(error).inline }; links = links ?? nil }
    }
}
