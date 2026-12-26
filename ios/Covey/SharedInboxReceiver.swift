import SwiftUI
import UserNotifications

/// Puts something shared from another app into the composer.
/// The person still reviews it, picks the model and taps Send; nothing is sent automatically.
@MainActor
enum SharedInboxReceiver {
    /// False when the share stays in the inbox for later.
    static func receive(_ item: SharedInboxItem, root: URL, model: AppModel) async -> Bool {
        // Right after start-up the models are still on their way, and they decide which files can be read.
        for _ in 0..<100 where model.selectedModel == nil && !item.files.isEmpty {
            do { try await Task.sleep(for: .milliseconds(100)) } catch { return false }
            guard model.canUseAccount else { return false }
        }
        guard model.canUseAccount else { return false }
        guard item.files.isEmpty || model.selectedModel != nil else {
            model.showError(L10n.text("模型还没有加载好"), L10n.text("分享的内容已保留。请检查网络，再重新打开 Covey。"))
            return false
        }
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [SharedInbox.notificationIdentifier(for: item.id)])
        await makeRoom(in: model)
        guard model.canUseAccount else { return false }
        defer { SharedInbox.remove(item.id, root: root) }

        let shared = item.draftText
        if !shared.isEmpty { model.draft = isBlank(model.draft) ? shared : model.draft + "\n\n" + shared }
        // A page that has only just come forward does not take the keyboard yet. Without it the box shows one line of what arrived.
        try? await Task.sleep(for: .milliseconds(350))
        model.requestComposerFocus()
        guard !item.files.isEmpty else { return true }
        guard model.selectedModel?.media.canUpload == true else {
            model.banner = L10n.text("当前模型不支持附件，只带入了文字。换一个支持附件的模型后可重新分享。")
            return true
        }
        await attach(item, root: root, model: model)
        return true
    }

    /// What is being written stays, and the share joins it. Otherwise the share starts a new conversation.
    /// A temporary chat stays too: leaving it would delete it.
    private static func makeRoom(in model: AppModel) async {
        let closed = model.conversation?.policyClosed == true || model.openImageTask != nil
        let writing = !isBlank(model.draft) || !model.draftAttachments.isEmpty
        let used = model.conversation?.messages.isEmpty == false
        guard closed || (used && !writing && !model.isTemporaryChat) else { return }
        let text = model.draft
        await model.newConversation()
        if model.conversation == nil { model.draft = text }
        // Lets the page take in the new chat first; what belongs to the last one is put away with that change.
        try? await Task.sleep(for: .milliseconds(80))
    }

    private static func attach(_ item: SharedInboxItem, root: URL, model: AppModel) async {
        let start = model.draftInputContext()
        // Keeps Send off until the last file is in.
        let preparation = model.beginMediaPreparation(context: start)
        defer { if let preparation { model.endMediaPreparation(preparation) } }
        var refused: [String] = []
        for (index, file) in item.files.enumerated() {
            if model.draftAttachments.count >= MediaInputPolicy.maximumCount {
                refused.append(contentsOf: item.files[index...].map { L10n.text("\(name($0))：每次最多添加 \(MediaInputPolicy.maximumCount) 个附件") })
                break
            }
            guard let url = SharedInbox.fileURL(file, of: item, root: root) else {
                refused.append(L10n.text("\(name(file))：无法读取文件"))
                continue
            }
            do {
                // The list of models can arrive in between and change the selected one: then the file is read again for that model.
                var added = false
                for _ in 0..<3 where !added {
                    let context = model.draftInputContext()
                    // Another conversation was opened meanwhile.
                    guard context.draftEpoch == start.draftEpoch, context.identity == start.identity else { return }
                    added = try await model.attach(url, named: name(file), context: context)
                }
                if !added { refused.append(L10n.text("\(name(file))：无法读取文件")) }
            } catch { refused.append(L10n.text("\(name(file))：\(AppErrorText(error).inline)")) }
        }
        guard !refused.isEmpty else { return }
        let more = refused.count > 4 ? ["…"] : []
        model.showError(L10n.text("有 \(refused.count) 个附件没有添加"), (refused.prefix(4) + more).joined(separator: "\n"))
    }

    private static func name(_ file: SharedInboxItem.File) -> String { file.displayName.isEmpty ? L10n.text("附件") : file.displayName }
    private static func isBlank(_ text: String) -> Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
}

struct SharedInboxTrigger: Equatable {
    let check: UUID
    let ready: Bool
    let busy: Bool
}

/// Keeps the share sheet informed about sign-in and limits, and tells a signed-out person that a share is waiting.
struct SharedInboxWatch: ViewModifier {
    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase
    let check: UUID
    let signInVisible: Bool

    private var status: SharedInbox.Status? {
        guard !model.isBootstrapping else { return nil }
        let source = model.selectedModel?.source ?? .official
        let limits = source == .official ? model.planLimits : .standard
        return SharedInbox.Status(signedIn: model.canUseAccount, maximumFiles: limits.maxAttachments, maximumFileBytes: limits.maxFileBytes)
    }

    func body(content: Content) -> some View {
        content
            .onChange(of: status, initial: true) { _, status in
                if let status, let root = SharedInbox.defaultRoot { SharedInbox.save(status, root: root) }
            }
            .task(id: SharedInboxTrigger(check: check, ready: scenePhase == .active && signInVisible, busy: false)) {
                guard scenePhase == .active, signInVisible, let root = SharedInbox.defaultRoot,
                      !SharedInbox.pending(root: root).isEmpty else { return }
                // Coming to the front starts this twice; two notices at once would cancel each other out.
                do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
                model.banner = L10n.text("已收到分享的内容，登录后会放进输入框。")
            }
    }
}
