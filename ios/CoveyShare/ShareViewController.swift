import SwiftUI
import UIKit
import UniformTypeIdentifiers
import UserNotifications

/// "Share → Covey": collects text, links, images and documents, lets the person add what they want
/// Covey to do, then hands everything to the app as a draft. Nothing is sent to any model from here.
final class ShareViewController: UIViewController {
    private let state = ShareState()
    private var loading: Task<Void, Never>?

    override init(nibName: String?, bundle: Bundle?) {
        ShownLanguage.putFirst()
        super.init(nibName: nibName, bundle: bundle)
    }
    required init?(coder: NSCoder) { fatalError("The share sheet has no storyboard") }

    override func viewDidLoad() {
        super.viewDidLoad()
        let host = UIHostingController(rootView: ShareComposerView(state: state,
            cancel: { [weak self] in self?.cancel() },
            send: { [weak self] in self?.send() },
            done: { [weak self] in self?.extensionContext?.completeRequest(returningItems: nil) }))
        addChild(host)
        host.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            host.view.topAnchor.constraint(equalTo: view.topAnchor),
            host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        host.didMove(toParent: self)
        loading = Task { await state.load(extensionContext?.inputItems as? [NSExtensionItem] ?? []) }
    }

    /// Swiping the sheet away does not go through "Cancel".
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        loading?.cancel()
        state.discard()
    }

    private func cancel() {
        loading?.cancel()
        state.discard()
        extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
    }

    private func send() {
        guard let id = state.commit() else { return }
        Task { @MainActor in
            if await Self.postContinueNotification(for: id) {
                extensionContext?.completeRequest(returningItems: nil)
            } else {
                state.phase = .handedOff
            }
        }
    }

    /// Share extensions have no public API to open their app, so Covey collects the share the next
    /// time it becomes active. When the person allows Covey's banners, a local notification lets them
    /// get there in one tap; otherwise the sheet tells them to open Covey.
    private static func postContinueNotification(for id: UUID) async -> Bool {
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        guard settings.authorizationStatus == .authorized, settings.alertSetting == .enabled else { return false }
        let content = UNMutableNotificationContent()
        content.title = ShareText.notificationTitle
        content.body = ShareText.notificationBody
        content.threadIdentifier = "tora-share"
        content.targetContentIdentifier = SharedInbox.link(for: id).absoluteString
        let request = UNNotificationRequest(identifier: SharedInbox.notificationIdentifier(for: id), content: content, trigger: nil)
        do {
            try await center.add(request)
            return true
        } catch {
            return false
        }
    }
}

@MainActor
final class ShareState: ObservableObject {
    enum Phase: Equatable { case loading, ready, empty, failed(String), handedOff }
    struct Entry: Identifiable, Equatable {
        enum Kind { case text, link, image, document }
        let id = UUID()
        let kind: Kind
        let title: String
        var detail: String? = nil
    }
    /// Something that can't come along, and why.
    struct Refusal: Identifiable, Equatable {
        let id = UUID()
        let title: String
        let reason: String
    }
    private struct Refused: Error { let reason: String; var name = "" }

    @Published var phase: Phase = .loading
    @Published var prompt = ""
    @Published private(set) var entries: [Entry] = []
    @Published private(set) var refusals: [Refusal] = []

    private let itemID = UUID()
    private var texts: [String] = []
    private var urls: [String] = []
    private var linkTitles: [String: String] = [:]
    private var files: [SharedInboxItem.File] = []
    private var committed = false
    private let root = SharedInbox.defaultRoot
    private let status: SharedInbox.Status?
    /// The app's usual limits until it has told this share sheet those of the plan.
    private var maximumFiles: Int { status?.maximumFiles ?? 10 }
    private var maximumFileBytes: Int { status?.maximumFileBytes ?? 10 * 1024 * 1024 }
    var needsSignIn: Bool { status?.signedIn == false }

    init() { status = root.flatMap { SharedInbox.status(root: $0) } }

    func load(_ items: [NSExtensionItem]) async {
        guard let root else { phase = .failed(ShareText.unavailable); return }
        // Also clears what earlier shares left behind when Covey was not opened since.
        _ = SharedInbox.pending(root: root)
        let folder: URL
        do { folder = try SharedInbox.prepare(itemID, root: root) }
        catch { phase = .failed(ShareText.unavailable); return }
        for item in items {
            let before = entries.count + refusals.count, links = urls.count
            for provider in item.attachments ?? [] {
                guard !Task.isCancelled else { return }
                await take(provider, folder: folder)
            }
            let words = (item.attributedTitle ?? item.attributedContentText)?.string.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard !words.isEmpty else { continue }
            if urls.count == links + 1, let url = urls.last, words != url, words.count <= 200, !words.contains(where: \.isNewline) {
                linkTitles[url] = words
                if let index = entries.lastIndex(where: { $0.kind == .link }) {
                    entries[index] = Entry(kind: .link, title: words, detail: entries[index].title)
                }
            } else if entries.count + refusals.count == before {
                // Some apps give nothing but these words.
                add(text: words)
            }
        }
        guard !Task.isCancelled else { return }
        phase = entries.isEmpty ? .empty : .ready
    }

    private func take(_ provider: NSItemProvider, folder: URL) async {
        let suggested = provider.suggestedName ?? ""
        let unnamed = provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) ? ShareText.picture : ShareText.untitled
        do {
            if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                return try await add(file: provider, type: .image, kind: .image, folder: folder)
            }
            if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                let type = provider.registeredTypeIdentifiers.compactMap { UTType($0) }.first { !$0.conforms(to: .url) }
                guard let type else { throw Refused(reason: ShareText.unreadable) }
                return try await add(file: provider, type: type, kind: .document, folder: folder)
            }
            let documents = SharedInbox.documentExtensions.filter { $0 != "txt" }.sorted().compactMap { UTType(filenameExtension: $0) }.filter { !$0.isDynamic }
            if let type = documents.first(where: { provider.hasItemConformingToTypeIdentifier($0.identifier) }) {
                return try await add(file: provider, type: type, kind: .document, folder: folder)
            }
            if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                guard let url = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL else { throw Refused(reason: ShareText.unreadable) }
                guard !urls.contains(url.absoluteString) else { return }
                urls.append(url.absoluteString)
                entries.append(Entry(kind: .link, title: url.host() ?? url.absoluteString))
                return
            }
            if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                // Selected text arrives as a string; a .txt file can arrive as a file.
                let item = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier)
                if let text = item as? String { return add(text: text) }
                if let data = item as? Data, let text = String(data: data, encoding: .utf8) { return add(text: text) }
                return try await add(file: provider, type: .plainText, kind: .document, folder: folder)
            }
            throw Refused(reason: ShareText.unsupported)
        } catch {
            let refused = error as? Refused
            let title = [refused?.name ?? "", suggested, unnamed].first { !$0.isEmpty } ?? unnamed
            refusals.append(Refusal(title: title, reason: refused?.reason ?? ShareText.unreadable))
        }
    }

    private func add(text: String) {
        let whole = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let value = String(whole.prefix(SharedInbox.maximumTextCharacters))
        guard !value.isEmpty, !texts.contains(value) else { return }
        texts.append(value)
        entries.append(Entry(kind: .text, title: String(value.prefix(80)), detail: value.count < whole.count ? ShareText.shortened : nil))
    }

    /// Copies on disk, so that a large file never has to fit into the little memory a share sheet has.
    private func add(file provider: NSItemProvider, type: UTType, kind: Entry.Kind, folder: URL) async throws {
        guard files.count < maximumFiles else { throw Refused(reason: ShareText.tooMany(maximumFiles)) }
        let stored = UUID().uuidString
        let limit = kind == .image ? SharedInbox.maximumImageBytes : maximumFileBytes
        let suggested = provider.suggestedName
        let copied: Result<SharedInboxItem.File, Refused>? = await withCheckedContinuation { continuation in
            _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
                guard let url else { continuation.resume(returning: nil); return }
                let ext = (url.pathExtension.isEmpty ? type.preferredFilenameExtension ?? "" : url.pathExtension).lowercased()
                let display = Self.displayName(suggested, file: url, ext: ext)
                guard kind == .image || SharedInbox.documentExtensions.contains(ext) else {
                    continuation.resume(returning: .failure(Refused(reason: ShareText.unsupported, name: display))); return
                }
                let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
                guard size > 0 else { continuation.resume(returning: .failure(Refused(reason: ShareText.unreadable, name: display))); return }
                guard size <= limit else { continuation.resume(returning: .failure(Refused(reason: ShareText.tooLarge(limit), name: display))); return }
                let name = stored + "." + (ext.isEmpty ? "dat" : ext)
                do {
                    try FileManager.default.copyItem(at: url, to: folder.appendingPathComponent(name))
                    continuation.resume(returning: .success(.init(storedName: name, displayName: display)))
                } catch { continuation.resume(returning: .failure(Refused(reason: ShareText.unreadable, name: display))) }
            }
        }
        let file: SharedInboxItem.File
        if let copied { file = try copied.get() }
        else if kind == .image, let image = try? await provider.loadItem(forTypeIdentifier: type.identifier) as? UIImage,
                let data = image.jpegData(compressionQuality: 0.9) {
            // A picture that never was a file, such as one straight out of an editor.
            file = .init(storedName: stored + ".jpg", displayName: (suggested ?? ShareText.picture) + ".jpg")
            try data.write(to: folder.appendingPathComponent(file.storedName), options: .completeFileProtection)
        } else { throw Refused(reason: ShareText.unreadable) }
        files.append(file)
        entries.append(Entry(kind: kind, title: file.displayName))
    }

    private nonisolated static func displayName(_ suggested: String?, file: URL, ext: String) -> String {
        var name = suggested ?? file.lastPathComponent
        if !ext.isEmpty, (name as NSString).pathExtension.lowercased() != ext { name += "." + ext }
        return String(name.filter { !$0.isNewline }.suffix(120))
    }

    /// Writes the manifest; returns the share's id for the app link.
    func commit() -> UUID? {
        guard let root, phase == .ready, !committed else { return nil }
        let item = SharedInboxItem(id: itemID, createdAt: Date(), prompt: prompt, texts: texts, urls: urls, files: files, linkTitles: linkTitles)
        do { try SharedInbox.write(item, root: root) } catch { phase = .failed(ShareText.unavailable); return nil }
        committed = true
        return itemID
    }

    /// Leaves nothing behind when the sheet goes away without "Add".
    func discard() {
        if let root, !committed { SharedInbox.remove(itemID, root: root) }
    }
}

enum ShareText {
    static func t(_ key: String) -> String { NSLocalizedString(key, comment: "") }
    static var title: String { t("添加到 Covey") }
    static var cancel: String { t("取消") }
    static var send: String { t("添加") }
    static var done: String { t("完成") }
    static var prompt: String { t("想问什么？（可选）") }
    static var note: String { t("内容会放进 Covey 的输入框，由你确认后再发送。") }
    static var signInNote: String { t("登录 Covey 后，内容会放进输入框，由你确认后再发送。") }
    static var empty: String { t("没有可以添加的内容。支持文字、链接、图片和文档。") }
    static var unavailable: String { t("暂时无法添加到 Covey，请稍后再试。") }
    static var handedOff: String { t("已添加。打开 Covey 即可继续。") }
    static var handedOffSignIn: String { t("已添加。打开 Covey 并登录后即可继续。") }
    static var notificationTitle: String { t("已收到分享的内容") }
    static var notificationBody: String { t("轻点在 Covey 中继续。") }
    static var untitled: String { t("未命名文件") }
    static var picture: String { t("图片") }
    static var refused: String { t("无法添加") }
    static var unsupported: String { t("不支持这种类型") }
    static var unreadable: String { t("无法读取") }
    static var shortened: String { t("内容较长，只带入开头部分") }
    static func tooLarge(_ bytes: Int) -> String { String(format: t("超过 %d MB"), bytes / (1024 * 1024)) }
    static func tooMany(_ count: Int) -> String { String(format: t("每次最多添加 %d 个附件"), count) }
}

struct ShareComposerView: View {
    @ObservedObject var state: ShareState
    let cancel: () -> Void
    let send: () -> Void
    let done: () -> Void
    @FocusState private var promptFocused: Bool

    var body: some View {
        NavigationStack {
            content
                .navigationTitle(ShareText.title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        if state.phase != .handedOff { Button(ShareText.cancel, action: cancel) }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        if state.phase == .handedOff {
                            Button(ShareText.done, action: done).fontWeight(.semibold)
                        } else {
                            Button(ShareText.send, action: send)
                                .fontWeight(.semibold)
                                .disabled(state.phase != .ready)
                        }
                    }
                }
        }
    }

    @ViewBuilder
    private var content: some View {
        switch state.phase {
        case .loading:
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        case .empty:
            if state.refusals.isEmpty { message(ShareText.empty, systemImage: "tray") }
            else { Form { refusalSection } }
        case .failed(let text):
            message(text, systemImage: "exclamationmark.triangle")
        case .handedOff:
            message(state.needsSignIn ? ShareText.handedOffSignIn : ShareText.handedOff, systemImage: "checkmark.circle")
        case .ready:
            Form {
                Section {
                    TextField(ShareText.prompt, text: $state.prompt, axis: .vertical)
                        .lineLimit(2...6)
                        .focused($promptFocused)
                } footer: {
                    Text(state.needsSignIn ? ShareText.signInNote : ShareText.note)
                }
                Section {
                    ForEach(state.entries) { entry in
                        Label {
                            Text(entry.title).lineLimit(2)
                            if let detail = entry.detail { Text(detail).font(.footnote).foregroundStyle(.secondary) }
                        } icon: {
                            Image(systemName: icon(entry.kind)).foregroundStyle(.secondary)
                        }
                    }
                }
                if !state.refusals.isEmpty { refusalSection }
            }
            .onAppear { promptFocused = true }
        }
    }

    private var refusalSection: some View {
        Section(ShareText.refused) {
            ForEach(state.refusals) { item in
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.title).lineLimit(1).truncationMode(.middle)
                    Text(item.reason).font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
    }

    private func message(_ text: String, systemImage: String) -> some View {
        VStack(spacing: 12) {
            Image(systemName: systemImage).font(.system(size: 32, weight: .regular)).foregroundStyle(.secondary)
            Text(text).multilineTextAlignment(.center).foregroundStyle(.secondary)
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func icon(_ kind: ShareState.Entry.Kind) -> String {
        switch kind {
        case .text: "text.alignleft"
        case .link: "link"
        case .image: "photo"
        case .document: "doc"
        }
    }
}
