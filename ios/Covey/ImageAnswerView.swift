import Photos
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// A picture's own bytes go out unchanged: the "AI generated" mark is also written in the file.
enum ImageExport {
    static func type(of data: Data) -> UTType { data.starts(with: [0x89, 0x50, 0x4E, 0x47]) ? .png : .jpeg }

    static func copy(_ data: Data) { UIPasteboard.general.setData(data, forPasteboardType: type(of: data).identifier) }

    static func saveToPhotos(_ data: Data) async throws {
        try await PHPhotoLibrary.shared().performChanges {
            let options = PHAssetResourceCreationOptions()
            options.originalFilename = "Covey-image." + (type(of: data).preferredFilenameExtension ?? "jpg")
            PHAssetCreationRequest.forAsset().addResource(with: .photo, data: data, options: options)
        }
    }

    static func file(_ data: Data) throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appending(path: "tora-image-" + UUID().uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let file = folder.appending(path: "Covey-image." + (type(of: data).preferredFilenameExtension ?? "jpg"))
        do { try data.write(to: file, options: [.atomic, .completeFileProtection]); return file }
        catch { try? FileManager.default.removeItem(at: folder); throw error }
    }
}

/// One job in a reply, with where it came from, the picture, and what can be done with it.
struct ImageAnswerView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let message: UUID
    let task: ImageTask
    /// Off for pictures inside a chat reply, which is made again as a whole.
    var regenerates = true
    @State private var image: UIImage?
    @State private var preview: UIImage?
    @State private var viewing: RemoteImage?
    @State private var editing: RemoteImage?
    @State private var info: RemoteImage?
    @State private var reported: RemoteImage?
    @State private var shared: SharedFile?
    @State private var confirmsDelete = false
    @State private var busy = false
    @State private var saved = false
    @State private var wasRunning = false

    private struct SharedFile: Identifiable { let id = UUID(); let url: URL }
    private var deleted: Bool { task.result?.deleted == true }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let source = task.sourceImageID, !deleted { ImageSourceRow(image: source) { viewing = RemoteImage(id: source) } }
            switch task.phase {
            case .failed: ended(task.failure.map { AppErrorText(image: $0).title } ?? L10n.text("图片没有生成"))
            case .cancelled: ended(L10n.text("已停止"))
            case _ where deleted: ended(L10n.text("图片已删除"))
            default:
                ImageTaskView(task: task, preview: preview, image: image, arrives: wasRunning) { viewing = task.result }
                if task.phase == .completed, let result = task.result {
                    // Has its place before it shows, so the conversation has already made room for it.
                    actions(result).opacity(image == nil ? 0 : 1).allowsHitTesting(image != nil).accessibilityHidden(image == nil)
                }
            }
        }
        .animation(wasRunning ? .easeOut(duration: reduceMotion ? 0.15 : 0.25).delay(reduceMotion ? 0 : 0.45) : nil, value: image != nil)
        .onChange(of: task.phase.isActive, initial: true) { _, active in if active { wasRunning = true } }
        .task(id: [model.owner, task.result?.id ?? "", task.phase.rawValue, String(deleted)]) { await load() }
        .task(id: model.imagePreview(task.id)) {
            guard let data = model.imagePreview(task.id) else { return }
            preview = try? await ImageThumbnails.shared.image("preview-\(task.id)-\(data.hashValue)", pixels: 900) { data }
        }
        .fullScreenCover(item: $viewing) { ChatImageViewer(initial: .remote($0)) }
        .fullScreenCover(item: $editing) { ImageEditorView(image: $0).environmentObject(model) }
        .sheet(item: $info) { ImageInfoView(image: $0).environmentObject(model) }
        .fullScreenCover(item: $reported) { PictureReportView(image: $0).environmentObject(model) }
        .sheet(item: $shared, onDismiss: { shared = nil }) { file in
            ImageShareSheet(url: file.url) { shared = nil }
                .onDisappear { try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent()) }
        }
        .alert(L10n.text("删除这张图片？"), isPresented: $confirmsDelete) {
            Button(L10n.text("删除"), role: .destructive) { perform { try await model.deleteImage($0) } }
            Button(L10n.text("取消"), role: .cancel) {}
        } message: { Text(L10n.text("图片会从所有对话和设备中永久删除，无法恢复。")) }
    }

    private func load() async {
        guard task.phase == .completed, !deleted, let result = task.result else { image = nil; return }
        let key = model.owner + result.id + "chat"
        if let ready = ImageThumbnails.shared.cached(key, pixels: 1_000) { image = ready; return }
        do { image = try await ImageThumbnails.shared.image(key, pixels: 1_000) { try await model.remoteImageData(result.id, .preview) } }
        catch { if !Task.isCancelled { model.show(error) } }
    }

    private var allowanceNote: String? {
        guard task.phase == .cancelled || task.phase == .failed, let used = task.usedAllowance else { return nil }
        return used ? L10n.text("已使用一次额度") : L10n.text("未使用额度")
    }

    private func ended(_ text: String) -> some View {
        HStack(spacing: 4) {
            Text([text, allowanceNote].compactMap { $0 }.joined(separator: " · ")).font(.subheadline).foregroundStyle(CoveyColor.stone)
            if regenerates, task.canRetry {
                Button(L10n.text("重试")) { CoveyHaptics.tap(); model.regenerateImage(message: message) }
                    .font(.subheadline.weight(.medium)).foregroundStyle(CoveyColor.ink)
                    .padding(.horizontal, 10).frame(minHeight: 44).contentShape(Rectangle())
                    .buttonStyle(.plain).disabled(model.openImageTask != nil)
                    .accessibilityIdentifier("image-retry")
            }
        }
        .frame(minHeight: 32)
    }

    private func actions(_ result: RemoteImage) -> some View {
        HStack(spacing: 0) {
            if model.selectedImageModel?.canEdit == true {
                icon("square.and.pencil", L10n.text("编辑图片"), "image-edit") { editing = result }.disabled(model.openImageTask != nil)
            }
            icon(saved ? "checkmark" : "arrow.down.to.line", saved ? L10n.text("已保存到相册") : L10n.text("保存到相册"), "image-save", action: save)
            icon("square.and.arrow.up", L10n.text("分享图片"), "image-share") {
                export { data, marked in
                    if marked { model.banner = L10n.text("这张图片较早生成，仍带有水印。") }
                    shared = SharedFile(url: try ImageExport.file(data))
                }
            }
            if regenerates {
                icon("arrow.clockwise", L10n.text("重新生成"), "image-regenerate") { model.regenerateImage(message: message) }.disabled(model.openImageTask != nil)
            }
            Menu {
                Button(L10n.text("复制图片"), systemImage: "doc.on.doc") {
                    export { data, marked in ImageExport.copy(data); model.banner = marked ? L10n.text("已复制。这张图片较早生成，仍带有水印。") : L10n.text("已复制") }
                }
                Button(L10n.text("图片信息"), systemImage: "info.circle") { CoveyHaptics.tap(); info = result }
                Button(L10n.text("举报图片"), systemImage: "exclamationmark.bubble") { CoveyHaptics.tap(); reported = result }
                Button(L10n.text("删除图片"), systemImage: "trash", role: .destructive) { CoveyHaptics.tap(); confirmsDelete = true }
            } label: { glyph("ellipsis") }
            .accessibilityLabel(L10n.text("更多选项")).accessibilityIdentifier("image-more")
            if busy { ProgressView().controlSize(.small) }
            Spacer(minLength: 0)
            if result.aiGenerated == true, result.visibleLabel != true { Text(L10n.text("AI 生成")).font(.caption).foregroundStyle(CoveyColor.stone).lineLimit(1).dynamicTypeSize(...DynamicTypeSize.xLarge) }
        }
        .frame(maxWidth: ImageTaskView.width)
        .buttonStyle(.plain)
        .foregroundStyle(CoveyColor.stone)
        .disabled(busy)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("image-actions")
    }

    private func icon(_ name: String, _ label: String, _ id: String, action: @escaping () -> Void) -> some View {
        Button { CoveyHaptics.tap(); action() } label: { glyph(name) }.accessibilityLabel(label).accessibilityIdentifier(id)
    }
    private func glyph(_ name: String) -> some View {
        Image(systemName: name).font(.system(size: 16)).foregroundStyle(CoveyColor.stone)
            .contentTransition(.symbolEffect(.replace))
            .frame(width: 44, height: 44, alignment: .leading).contentShape(Rectangle())
    }

    private func save() {
        export { data, marked in
            let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
            guard status == .authorized || status == .limited else {
                model.showError(L10n.text("无法保存到相册"), L10n.text("请在系统设置中允许保存图片到相册。")); return
            }
            try await ImageExport.saveToPhotos(data)
            CoveyHaptics.success(); saved = true
            if marked { model.banner = L10n.text("已保存。这张图片较早生成，仍带有水印。") }
            try? await Task.sleep(for: .seconds(1.6))
            saved = false
        }
    }

    private func perform(_ work: @escaping @MainActor (String) async throws -> Void) {
        guard !busy, let id = task.result?.id else { return }
        busy = true
        Task { @MainActor in
            defer { busy = false }
            do { try await work(id) } catch { model.show(error) }
        }
    }

    /// Works on the file as it may leave the app, and whether it still has a watermark nobody wanted.
    private func export(_ work: @escaping @MainActor (Data, Bool) async throws -> Void) {
        guard let result = task.result else { return }
        perform { _ in
            let file = try await model.exportedImage(.remote(result))
            try await work(file.data, file.stillMarked)
        }
    }
}

/// Asked only when stopping still uses the allowance. Before that a job is stopped at once, at no cost.
struct StopImageQuestion: ViewModifier {
    @Binding var task: ImageTask?
    @EnvironmentObject private var model: AppModel

    func body(content: Content) -> some View {
        content
            .alert(L10n.text("停止生成图片？"), isPresented: Binding(get: { task != nil }, set: { if !$0 { task = nil } }), presenting: task) { image in
                Button(L10n.text("停止"), role: .destructive) {
                    if model.isGeneratingInOpenConversation { Task { await model.stopGeneration() } } else { model.stopImage(image.id) }
                }
                Button(L10n.text("继续等待"), role: .cancel) {}
            } message: { _ in Text(L10n.text("已经开始生成，停止后仍会使用这次的额度。")) }
            // Finished in the meantime: there is nothing left to stop.
            .onChange(of: model.runningImageTask) { _, now in if let shown = task, now?.id != shown.id || now?.canCancel != true { task = nil } }
    }
}

/// The picture an edit started from, so a chain of edits can be followed.
private struct ImageSourceRow: View {
    @EnvironmentObject private var model: AppModel
    let image: String
    var open: () -> Void
    @State private var thumbnail: UIImage?
    @State private var missing = false

    var body: some View {
        if !missing {
            Button { CoveyHaptics.tap(); open() } label: {
                HStack(spacing: 8) {
                    RoundedRectangle(cornerRadius: 8, style: .continuous).fill(CoveyColor.card)
                        .overlay { if let thumbnail { Image(uiImage: thumbnail).resizable().scaledToFill() } }
                        .frame(width: 32, height: 32)
                        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    Text(L10n.text("基于这张图片")).font(.subheadline).foregroundStyle(CoveyColor.stone)
                }
                .frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(L10n.text("查看原图"))
            .accessibilityIdentifier("image-source")
            .task(id: model.owner + image) {
                do {
                    thumbnail = try await ImageThumbnails.shared.image(model.owner + image + "source", pixels: 120) {
                        // Already here in most cases, so no second size is downloaded.
                        try await model.remoteImageData(image, .preview)
                    }
                } catch ChatError.http(404, _, _) { missing = true } catch {}
            }
        }
    }
}

struct ImageInfoView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let image: RemoteImage

    var body: some View {
        NavigationStack {
            List {
                if let prompt = image.prompt, !prompt.isEmpty {
                    Section(L10n.text("描述")) { Text(prompt).textSelection(.enabled) }
                }
                Section {
                    if let id = image.model { row(L10n.text("模型"), model.imageModels.first { $0.id == id }?.name ?? id) }
                    if let width = image.width, let height = image.height { row(L10n.text("尺寸"), "\(width) × \(height)") }
                    if let created = image.createdAt {
                        row(L10n.text("创建时间"), Date(timeIntervalSince1970: created / 1000).formatted(.dateTime.year().month().day().hour().minute().locale(L10n.locale)))
                    }
                    if let depth = image.depth, depth > 0 { row(L10n.text("修改次数"), depth.formatted(.number.locale(L10n.locale))) }
                    if image.aiGenerated == true { row(L10n.text("来源"), L10n.text("AI 生成")) }
                }
            }
            .navigationTitle(L10n.text("图片信息")).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(L10n.text("关闭"), systemImage: "xmark") { dismiss() }.labelStyle(.iconOnly).accessibilityIdentifier("image-info-close")
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func row(_ title: String, _ value: String) -> some View {
        LabeledContent(title) { Text(value).foregroundStyle(CoveyColor.stone).multilineTextAlignment(.trailing) }
    }
}

/// Changes one picture: say what to change, and mark where if that helps.
struct ImageEditorView: View {
    let image: RemoteImage
    var onStarted: () -> Void = {}
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var picture: UIImage?
    @State private var text = ""
    @State private var marks: [ImageRegion] = []
    @State private var drawing: CGRect?
    @State private var focus = ChatTextFocus(focused: false)
    @State private var sending = false

    private var option: ImageModelInfo? { model.selectedImageModel }
    private var limit: Int { model.imageCapabilities?.limits.regionsPerImage ?? 0 }
    private var canMark: Bool { (option?.canMarkBox == true || option?.canMarkPoint == true) && marks.count < limit }
    private var canSend: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !sending }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button { CoveyHaptics.tap(); dismiss() } label: { CoveyGlyph(name: .close) }
                    .accessibilityLabel(L10n.text("关闭")).accessibilityIdentifier("image-editor-close")
                Spacer()
                Button { CoveyHaptics.tap(); marks.removeLast() } label: { Image(systemName: "arrow.uturn.backward") }
                    .disabled(marks.isEmpty)
                    .accessibilityLabel(L10n.text("撤销上一个标记")).accessibilityIdentifier("image-editor-undo")
            }
            .buttonStyle(ChromeButtonStyle())
            .overlay { Text(L10n.text("编辑图片")).font(.body.weight(.semibold)).dynamicTypeSize(...DynamicTypeSize.xxxLarge).accessibilityAddTraits(.isHeader) }
            .padding(.horizontal, CoveyLayout.headerInset).padding(.bottom, 12)

            canvas.frame(maxWidth: .infinity, maxHeight: .infinity).padding(.horizontal, CoveyLayout.composerInset)

            if option?.canMarkBox == true || option?.canMarkPoint == true {
                Text(option?.canMarkBox == true ? L10n.text("拖动框出要修改的位置，或轻点标记。模型会参考标记，附近也可能有变化。") : L10n.text("轻点标记要修改的位置。模型会参考标记，附近也可能有变化。"))
                    .font(.footnote).foregroundStyle(CoveyColor.stone).multilineTextAlignment(.center)
                    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
                    .padding(.horizontal, 36).padding(.top, 12)
            }
            field
        }
        .padding(.top, 8)
        .background(CoveyColor.chatCanvas.ignoresSafeArea())
        .foregroundStyle(CoveyColor.ink)
        .task {
            for (variant, pixels) in [(ImageVariant.preview, 1_280), (.original, 2_048)] {
                do { picture = try await ImageThumbnails.shared.image(model.owner + image.id + variant.rawValue + "edit", pixels: pixels) { try await model.remoteImageData(image.id, variant) } }
                catch { if picture == nil, !Task.isCancelled { model.show(error) }; return }
            }
        }
        .onChange(of: model.canUseAccount) { _, allowed in if !allowed { dismiss() } }
    }

    @ViewBuilder private var canvas: some View {
        if let picture {
            GeometryReader { geometry in
                let scale = min(geometry.size.width / picture.size.width, geometry.size.height / picture.size.height)
                let size = CGSize(width: picture.size.width * scale, height: picture.size.height * scale)
                Image(uiImage: picture).resizable()
                    .overlay { marksOverlay(size) }
                    .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .contentShape(Rectangle())
                    .gesture(DragGesture(minimumDistance: 0)
                        .onChanged { value in
                            guard canMark, option?.canMarkBox == true, hypot(value.translation.width, value.translation.height) > 8 else { return }
                            drawing = Self.box(value.startLocation, value.location, in: size)
                        }
                        .onEnded { value in
                            defer { drawing = nil }
                            guard canMark else { return }
                            if let drawing, drawing.width > 12, drawing.height > 12 { add(Self.region(drawing, in: size)) }
                            else if option?.canMarkPoint == true, hypot(value.translation.width, value.translation.height) <= 8 {
                                add(.point(x: ImageRegion.thousandth(value.location.x / size.width), y: ImageRegion.thousandth(value.location.y / size.height)))
                            }
                        })
                    .frame(width: size.width, height: size.height)
                    .position(x: geometry.size.width / 2, y: geometry.size.height / 2)
                    .accessibilityElement().accessibilityLabel(L10n.text("要修改的图片"))
                    .accessibilityValue(marks.isEmpty ? "" : L10n.text("已标记 \(marks.count) 处"))
                    .accessibilityIdentifier("image-editor-canvas")
            }
        } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
    }

    private func marksOverlay(_ size: CGSize) -> some View {
        Canvas { context, _ in
            func outline(_ rect: CGRect) {
                let path = Path(roundedRect: rect, cornerRadius: 6, style: .continuous)
                context.fill(path, with: .color(CoveyColor.action.opacity(0.16)))
                context.stroke(path, with: .color(.white), lineWidth: 4)
                context.stroke(path, with: .color(CoveyColor.action), lineWidth: 2)
            }
            for mark in marks {
                switch mark {
                case .box(let x1, let y1, let x2, let y2):
                    outline(CGRect(x: CGFloat(x1) / 1000 * size.width, y: CGFloat(y1) / 1000 * size.height,
                                   width: CGFloat(x2 - x1) / 1000 * size.width, height: CGFloat(y2 - y1) / 1000 * size.height))
                case .point(let x, let y):
                    let center = CGPoint(x: CGFloat(x) / 1000 * size.width, y: CGFloat(y) / 1000 * size.height)
                    let dot = Path(ellipseIn: CGRect(x: center.x - 8, y: center.y - 8, width: 16, height: 16))
                    context.fill(dot, with: .color(CoveyColor.action)); context.stroke(dot, with: .color(.white), lineWidth: 2.5)
                }
            }
            if let drawing { outline(drawing) }
        }
        .allowsHitTesting(false)
    }

    private var field: some View {
        HStack(alignment: .bottom, spacing: 0) {
            ChatTextInput(text: $text, placeholder: L10n.text("描述要修改的内容"), focus: focus, isEnabled: !sending, maximumLines: 4, send: send, allowsVoiceHold: false)
                .padding(.leading, 18).padding(.vertical, 12)
                .contentShape(Rectangle()).onTapGesture { focus = ChatTextFocus(focused: true) }
            Button(action: send) {
                ZStack {
                    Circle().fill(canSend || sending ? CoveyColor.action : CoveyColor.selection)
                    if sending { ProgressView().controlSize(.small).tint(.white) }
                    else { CoveyGlyph(name: .arrowUp).foregroundStyle(canSend ? .white : CoveyColor.ink) }
                }
                .frame(width: 32, height: 32).frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).disabled(!canSend)
            .accessibilityLabel(L10n.text("开始修改")).accessibilityIdentifier("image-editor-send")
            .padding(1)
        }
        .modifier(ComposerSurface())
        .background(KeyboardDismissExclusion())
        .frame(maxWidth: CoveyLayout.composerWidth)
        .padding(.horizontal, CoveyLayout.expandedComposerInset).padding(.vertical, 12)
    }

    private func add(_ mark: ImageRegion) { marks.append(mark); CoveyHaptics.selection() }

    private static func box(_ a: CGPoint, _ b: CGPoint, in size: CGSize) -> CGRect {
        CGRect(x: min(a.x, b.x), y: min(a.y, b.y), width: abs(a.x - b.x), height: abs(a.y - b.y)).intersection(CGRect(origin: .zero, size: size))
    }
    private static func region(_ box: CGRect, in size: CGSize) -> ImageRegion {
        .box(x1: ImageRegion.thousandth(box.minX / size.width), y1: ImageRegion.thousandth(box.minY / size.height),
             x2: ImageRegion.thousandth(box.maxX / size.width), y2: ImageRegion.thousandth(box.maxY / size.height))
    }

    private func send() {
        guard canSend else { return }
        CoveyHaptics.tap(); sending = true
        Task { @MainActor in
            defer { sending = false }
            let submission = ImageSubmission(prompt: text, modelID: option?.id, base: image, regions: marks)
            if !model.hasImageConsent {
                // The question is asked on the page underneath.
                dismiss(); onStarted()
                try? await Task.sleep(for: .milliseconds(500))
                _ = await model.submitImage(submission, inNewConversation: false)
                return
            }
            guard await model.submitImage(submission, inNewConversation: false) else { return }
            dismiss(); onStarted()
        }
    }
}
