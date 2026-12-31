import SwiftUI
import ImageIO
import PhotosUI
import UniformTypeIdentifiers
import CoreTransferable
import AVFoundation
import UIKit
import VisionKit

struct PickedMobileMedia: Transferable {
    let url: URL
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .item) { received in
            guard (try received.file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? .max) <= 30 * 1024 * 1024 else {
                throw ChatError.invalidResponse(L10n.text("附件过大，请选择较小的图片或视频。"))
            }
            let directory = FileManager.default.temporaryDirectory.appending(path: "tora-picked-" + UUID().uuidString, directoryHint: .isDirectory)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            let destination = directory.appending(path: received.file.lastPathComponent)
            do { try FileManager.default.copyItem(at: received.file, to: destination) }
            catch { try? FileManager.default.removeItem(at: directory); throw error }
            return Self(url: destination)
        }
    }
}

struct MobileUploadButton: View {
    /// A new value opens the camera, for the camera button of the widgets.
    var cameraRequest: UUID? = nil
    @EnvironmentObject private var model: AppModel
    @State private var showsPhotos = false
    @State private var showsFiles = false
    @State private var showsCamera = false
    @State private var showsScanner = false
    @State private var selected: [PhotosPickerItem] = []
    @State private var context: DraftInputContext?
    @State private var work: Task<Void, Never>?
    @State private var loading = false
    @State private var workID: UUID?
    @State private var cameraPermission: Task<Void, Never>?

    var body: some View {
        let capabilities = model.selectedModel?.media ?? MediaCapabilities()
        let uploadsUnavailable = model.draftAttachments.count >= MediaInputPolicy.maximumCount
        Group {
            if model.canUseAccount {
                Menu {
                    if capabilities.images || capabilities.localDocuments {
                        Button(L10n.text("拍照"), systemImage: "camera") { openCamera() }
                            .disabled(uploadsUnavailable)
                    }
                    if capabilities.images || capabilities.localDocuments {
                        Button(L10n.text("扫描文档"), systemImage: "doc.viewfinder") { openCamera(scanning: true) }
                            .disabled(uploadsUnavailable)
                    }
                    if capabilities.images || capabilities.videos || capabilities.localDocuments {
                        Button(L10n.text("相册"), systemImage: "photo.on.rectangle") {
                            context = model.draftInputContext(); selected = []; showsPhotos = true
                        }
                        .disabled(uploadsUnavailable)
                    }
                    if capabilities.canUpload {
                        Button(L10n.text("文件"), systemImage: "folder") {
                            context = model.draftInputContext(); showsFiles = true
                        }
                        .disabled(uploadsUnavailable)
                    }
                } label: {
                    Group { if loading || model.isImportingAttachments { ProgressView().controlSize(.mini) } else { CoveyGlyph(name: .plus) } }
                        .font(.system(size: 21, weight: .medium))
                        .foregroundStyle(.primary)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(model.isGenerating || model.isVoiceBusy || loading || model.scanProgress != nil)
                .accessibilityLabel(L10n.text("添加附件"))
            }
        }
        .photosPicker(isPresented: $showsPhotos, selection: $selected, maxSelectionCount: max(1, MediaInputPolicy.maximumCount - model.draftAttachments.count),
                      matching: photoFilter(capabilities))
        .fullScreenCover(isPresented: $showsCamera) {
            CameraCapture { result in
                showsCamera = false
                switch result {
                case .success(let url): if let url, let context { importFiles([url], context: context, ownedTemporary: true) }
                case .failure(let error): model.show(error)
                }
            }
            .ignoresSafeArea()
        }
        .fullScreenCover(isPresented: $showsScanner) {
            DocumentScanner { result in
                showsScanner = false
                switch result {
                case .success(let pages):
                    guard let pages, let context else { return }
                    model.addScan(pages: pages.count, context: context, page: { pages.image($0) }, ready: { try await ScannedPages.waitForForeground() })
                case .failure(let error): model.show(error)
                }
            }
            .ignoresSafeArea()
        }
        .fileImporter(isPresented: $showsFiles, allowedContentTypes: Self.fileTypes(capabilities), allowsMultipleSelection: true) { result in
            guard let context else { return }
            switch result {
            case .success(let urls):
                guard urls.count <= MediaInputPolicy.maximumCount - model.draftAttachments.count else {
                    model.showError(L10n.text("选择的附件过多"), L10n.text("每次最多添加 \(MediaInputPolicy.maximumCount) 个附件。"))
                    return
                }
                importFiles(urls, context: context)
            case .failure(let error):
                if (error as NSError).code != NSUserCancelledError { model.show(error) }
            }
        }
        .onChange(of: selected) { _, items in
            guard !items.isEmpty, let context else { return }
            work?.cancel()
            let id = UUID(); workID = id
            loading = true
            let preparation = model.beginMediaPreparation(context: context)
            work = Task { @MainActor in
                defer { if workID == id { loading = false }; if let preparation { model.endMediaPreparation(preparation) } }
                for item in items {
                    guard !Task.isCancelled, preparation != nil else { break }
                    do {
                        guard let file = try await item.loadTransferable(type: PickedMobileMedia.self) else { throw ChatError.storage }
                        defer { try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent()) }
                        await model.importAttachment(from: file.url, context: context)
                    } catch { if !Task.isCancelled, model.owner == context.owner { model.show(error) } }
                }
            }
        }
        .onChange(of: model.draftInputContext()) { old, new in
            // A scan fits every model: pages already taken are not lost when only the model changes.
            if showsScanner, old.isSameDraft(as: new) { return }
            cancel()
        }
        .onChange(of: cameraRequest) { _, request in
            guard request != nil, model.canUseAccount, !loading, !showsScanner, model.scanProgress == nil else { return }
            guard model.draftAttachments.count < MediaInputPolicy.maximumCount else {
                model.showError(L10n.text("选择的附件过多"), L10n.text("每次最多添加 \(MediaInputPolicy.maximumCount) 个附件。"))
                return
            }
            openCamera()
        }
        .onDisappear { if !showsCamera && !showsScanner && !showsPhotos && !showsFiles { cancel() } }
    }

    private func importFiles(_ urls: [URL], context: DraftInputContext, ownedTemporary: Bool = false) {
        work?.cancel()
        let id = UUID(); workID = id
        let preparation = model.beginMediaPreparation(context: context)
        loading = true
        work = Task { @MainActor in
            defer {
                if workID == id { loading = false }
                if let preparation { model.endMediaPreparation(preparation) }
                if ownedTemporary { for url in urls { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) } }
            }
            guard preparation != nil else { return }
            for url in urls { await model.importAttachment(from: url, context: context) }
        }
    }

    private func openCamera(scanning: Bool = false) {
        guard scanning ? VNDocumentCameraViewController.isSupported : UIImagePickerController.isSourceTypeAvailable(.camera) else { model.showSentences(L10n.text("当前设备没有可用相机。")); return }
        let request = model.draftInputContext()
        context = request
        cameraPermission?.cancel()
        cameraPermission = Task { @MainActor in
            let allowed = await AVCaptureDevice.requestAccess(for: .video)
            guard !Task.isCancelled, model.draftInputContext() == request else { return }
            if allowed, scanning { showsScanner = true }
            else if allowed { showsCamera = true }
            else { model.showPermissionDenied(.camera) }
        }
    }

    private func cancel() {
        work?.cancel(); work = nil; workID = nil; loading = false
        cameraPermission?.cancel(); cameraPermission = nil
        showsCamera = false; showsScanner = false; showsPhotos = false; showsFiles = false; selected = []
    }
    private func photoFilter(_ c: MediaCapabilities) -> PHPickerFilter { c.images && c.videos ? .any(of: [.images, .videos]) : c.videos ? .videos : .images }
    static func fileTypes(_ c: MediaCapabilities) -> [UTType] {
        var types: [UTType] = []
        if c.images || c.localDocuments { types.append(.image) }
        if c.videos { types += [.mpeg4Movie, .quickTimeMovie] }
        if c.canUpload { types += [.pdf, .plainText, .json, .commaSeparatedText, Self.markdownType] }
        if c.documentParsing { types += Self.uploadedOfficeTypes }
        else if c.localDocuments { types += Self.localOfficeTypes }
        return types.isEmpty ? [.image] : types
    }
    // The system's type database is asked once; this list is read with every update of the composer.
    private static let markdownType = UTType(filenameExtension: "md") ?? .plainText
    private static let uploadedOfficeTypes = DeepSeekDocumentPolicy.officeTypes.keys.compactMap { UTType(filenameExtension: $0) }
    private static let localOfficeTypes = LocalDocumentText.officeExtensions.compactMap { UTType(filenameExtension: $0) }
}

/// Images and files dragged in from another app, beside Covey in Split View, join the draft through
/// the same model checks, size limit and count limit as the attachment menu.
struct ChatAttachmentDrop: ViewModifier {
    @EnvironmentObject private var model: AppModel
    var isEnabled: Bool
    @State private var targeted = false

    func body(content: Content) -> some View {
        let capabilities = model.selectedModel?.media ?? MediaCapabilities()
        let accepts = isEnabled && model.canUseAccount && capabilities.canUpload
        content
            .onDrop(of: accepts ? MobileUploadButton.fileTypes(capabilities) : [], isTargeted: $targeted) { providers in
                receive(providers, types: MobileUploadButton.fileTypes(capabilities))
            }
            .overlay {
                if targeted && accepts {
                    Rectangle().fill(CoveyColor.mist.opacity(0.35))
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
            }
    }

    private func receive(_ providers: [NSItemProvider], types: [UTType]) -> Bool {
        guard isEnabled, model.canUseAccount, !model.isGenerating, !model.isVoiceBusy else { return false }
        let room = MediaInputPolicy.maximumCount - model.draftAttachments.count
        let accepted = providers.filter { provider in types.contains { provider.hasItemConformingToTypeIdentifier($0.identifier) } }
        guard !accepted.isEmpty else { return false }
        guard accepted.count <= room else {
            model.showError(L10n.text("选择的附件过多"), L10n.text("每次最多添加 \(MediaInputPolicy.maximumCount) 个附件。"))
            return false
        }
        let context = model.draftInputContext()
        Task { @MainActor in
            guard let preparation = model.beginMediaPreparation(context: context) else { return }
            defer { model.endMediaPreparation(preparation) }
            for provider in accepted {
                do {
                    let file = try await Self.load(provider)
                    defer { try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent()) }
                    await model.importAttachment(from: file.url, context: context)
                } catch { if model.owner == context.owner { model.show(error) } }
            }
        }
        return true
    }

    private static func load(_ provider: NSItemProvider) async throws -> PickedMobileMedia {
        try await withCheckedThrowingContinuation { continuation in
            _ = provider.loadTransferable(type: PickedMobileMedia.self) { continuation.resume(with: $0) }
        }
    }
}

struct CameraCapture: UIViewControllerRepresentable {
    var completion: (Result<URL?, Error>) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(completion: completion) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.mediaTypes = [UTType.image.identifier]
        picker.cameraCaptureMode = .photo
        picker.delegate = context.coordinator
        return picker
    }
    func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}
    final class Coordinator: NSObject, UINavigationControllerDelegate, UIImagePickerControllerDelegate {
        let completion: (Result<URL?, Error>) -> Void
        init(completion: @escaping (Result<URL?, Error>) -> Void) { self.completion = completion }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { completion(.success(nil)) }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            do {
                guard let image = info[.originalImage] as? UIImage, let data = image.jpegData(compressionQuality: 0.9) else { throw ChatError.storage }
                let folder = FileManager.default.temporaryDirectory.appending(path: "tora-camera-" + UUID().uuidString, directoryHint: .isDirectory)
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
                let url = folder.appending(path: L10n.text("拍摄照片.jpg"))
                do {
                    try data.write(to: url, options: .atomic)
                    try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: url.path)
                } catch { try? FileManager.default.removeItem(at: folder); throw error }
                completion(.success(url))
            } catch { completion(.failure(error)) }
        }
    }
}

struct MobileAttachmentStrip: View {
    @EnvironmentObject private var model: AppModel
    let attachments: [ChatAttachment]
    var removable = false

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(attachments) { item in
                    HStack(spacing: 6) {
                        AttachmentThumbnail(attachment: item)
                        if removable {
                            Button { model.removeDraftAttachment(item.id) } label: {
                                Image(systemName: "xmark").font(.system(size: 12, weight: .semibold)).foregroundStyle(CoveyColor.stone)
                                    .frame(width: item.kind == .image ? 44 : 36, height: 44).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            // 图片只显示缩略图，不读出也不显示文件名。
                            .accessibilityLabel(item.kind == .image ? L10n.text("移除图片") : L10n.text("移除附件 \(item.name)"))
                        }
                    }
                    .padding(6)
                    .background(CoveyColor.card, in: RoundedRectangle(cornerRadius: item.kind == .image ? 12 : 16, style: .continuous))
                    // The field has the same colour in the dark; without an edge the cards would run together.
                    .overlay { if item.kind != .image { RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(CoveyColor.line.opacity(0.7), lineWidth: 0.5) } }
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("attachment-card")
                }
                if removable, let progress = model.scanProgress { ScanProgressCard(progress: progress) }
            }
        }
        .frame(height: 76)
        .defaultScrollAnchor(removable ? .leading : .trailing, for: .alignment)
        .defaultScrollAnchor(removable ? .leading : .trailing, for: .initialOffset)
    }
}

private struct AttachmentThumbnail: View {
    @EnvironmentObject private var model: AppModel
    var attachment: ChatAttachment
    @State private var image: UIImage?
    @State private var showsViewer = false
    @State private var showsScan = false
    @Environment(\.displayScale) private var displayScale

    /// As sharp as the whole picture scaled down to fill the square: its short side gets every pixel the square has.
    nonisolated private static func thumbnail(_ data: Data, shortSide: CGFloat) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        let width = (properties?[kCGImagePropertyPixelWidth] as? CGFloat) ?? 0, height = (properties?[kCGImagePropertyPixelHeight] as? CGFloat) ?? 0
        guard width > 0, height > 0 else { return UIImage(data: data) }
        let longSide = ceil(shortSide * max(width, height) / min(width, height))
        guard longSide < max(width, height),
              let small = CGImageSourceCreateThumbnailAtIndex(source, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true,
                  kCGImageSourceShouldCacheImmediately: true, kCGImageSourceCreateThumbnailWithTransform: true,
                  kCGImageSourceThumbnailMaxPixelSize: longSide] as CFDictionary) else { return UIImage(data: data) }
        return UIImage(cgImage: small)
    }

    private var label: String {
        if let scan = attachment.scan { return (attachment.name as NSString).deletingPathExtension + ", " + ScanLabel.details(scan) }
        if attachment.kind == .image { return L10n.text("图片") }
        return L10n.text("\(attachment.kind == .video ? L10n.text("视频") : L10n.text("文件"))附件，\(attachment.name)")
    }

    var body: some View {
        HStack(spacing: 6) {
            if let scan = attachment.scan { ScanLabel(attachment: attachment, scan: scan, firstPage: image) }
            else if let image { Image(uiImage: image).resizable().scaledToFill().frame(width: 54, height: 54).clipped().clipShape(RoundedRectangle(cornerRadius: 8)).modifier(ImageZoomSource(id: ChatImageReference.attachment(attachment).id, radius: 8)) }
            else if attachment.kind == .image { Image(systemName: "photo").frame(width: 30, height: 44) }
            else { FileLabel(attachment: attachment) }
        }
        .foregroundStyle(CoveyColor.ink)
        .task(id: model.owner + attachment.id.uuidString) {
            image = nil
            guard attachment.kind == .image || attachment.scan != nil else { return }
            let owner = model.owner
            // The picture is stored up to 3,000 pixels wide and shown 54 points wide. Decoded whole, on the main thread,
            // it held up scrolling; it is now read at the size it is shown, away from the main thread.
            let side = 54 * displayScale, isScan = attachment.scan != nil
            if let data = try? await model.attachmentData(attachment), !Task.isCancelled, owner == model.owner {
                let small = await Task.detached(priority: .userInitiated) {
                    isScan ? ScannedDocument.draw(1, in: data, side: side * 2).map { UIImage(cgImage: $0) } : Self.thumbnail(data, shortSide: side)
                }.value
                if !Task.isCancelled, owner == model.owner { image = small }
            }
        }
        .accessibilityLabel(label)
        .accessibilityAddTraits(attachment.scan == nil ? [] : .isButton)
        .contentShape(Rectangle())
        .onTapGesture {
            if attachment.scan != nil { showsScan = true }
            else if image != nil { showsViewer = true }
        }
        .sheet(isPresented: $showsScan) { ScanPreview(attachment: attachment) }
        .fullScreenCover(isPresented: $showsViewer) {
            ChatImageViewer(initial: .attachment(attachment))
        }
    }
}

/// A file as its kind, its name, and what it is and how large. As tall as a picture's thumbnail beside it.
private struct FileLabel: View {
    let attachment: ChatAttachment

    private var name: (stem: String, type: String) {
        let url = URL(fileURLWithPath: attachment.name), type = url.pathExtension
        // Something like "v1.2 final" has no type after its dot.
        guard !type.isEmpty, type.count <= 5, type.allSatisfy({ $0.isLetter || $0.isNumber }) else { return (attachment.name, "") }
        return (url.deletingPathExtension().lastPathComponent, type.uppercased())
    }
    private var details: String {
        [name.type, attachment.byteCount > 0 ? Int64(attachment.byteCount).formatted(.byteCount(style: .file).locale(L10n.locale)) : ""].filter { !$0.isEmpty }.joined(separator: " · ")
    }
    private var look: (symbol: String, color: Color) {
        if attachment.kind == .video { return ("film", .purple) }
        return switch name.type {
        case "PDF": ("doc.richtext.fill", .red)
        case "CSV", "TSV", "XLS", "XLSX", "NUMBERS": ("tablecells.fill", .green)
        case "PPT", "PPTX", "KEY": ("rectangle.on.rectangle.angled.fill", .orange)
        case "JSON", "XML", "HTML", "CSS", "JS", "TS", "PY", "SWIFT", "YAML", "YML", "SQL", "SH": ("chevron.left.forwardslash.chevron.right", .indigo)
        case "MP3", "M4A", "WAV", "AAC", "FLAC": ("waveform", .pink)
        default: ("doc.text.fill", .blue)
        }
    }

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: look.symbol).font(.system(size: 18, weight: .medium)).foregroundStyle(look.color)
                .frame(width: 42, height: 42)
                .background(look.color.opacity(0.14), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text(name.stem).font(.subheadline.weight(.medium)).foregroundStyle(CoveyColor.ink)
                if !details.isEmpty { Text(details).font(.caption).foregroundStyle(CoveyColor.stone).monospacedDigit() }
            }
            .lineLimit(1)
            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
            .frame(maxWidth: 168, alignment: .leading)
            .fixedSize(horizontal: true, vertical: false)
        }
        .padding(.leading, 6).padding(.trailing, 8)
        .frame(height: 54)
    }
}
