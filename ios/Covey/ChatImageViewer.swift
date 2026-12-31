import SwiftUI
import UIKit
import Photos
import UniformTypeIdentifiers

// MARK: - Growing out of the page and back

extension EnvironmentValues {
    /// Shared by a page's pictures and the viewer they open, so each one grows from its place and returns to it.
    @Entry var imageZoom: Namespace.ID?
}

/// The place a picture opens from. Reduce Motion turns the growth into a fade; the system does that itself.
struct ImageZoomSource: ViewModifier {
    let id: String
    var radius: CGFloat = ImageTaskView.radius
    @Environment(\.imageZoom) private var space

    func body(content: Content) -> some View {
        if let space {
            content.matchedTransitionSource(id: id, in: space) { $0.clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous)) }
        } else { content }
    }
}

private struct ImageZoomDestination: ViewModifier {
    let id: String
    @Environment(\.imageZoom) private var space
    func body(content: Content) -> some View {
        if let space { content.navigationTransition(.zoom(sourceID: id, in: space)) } else { content }
    }
}

// MARK: - Viewer

/// One conversation's pictures, full screen. The picture is the page: on the app's own background with controls,
/// on black without them. A tap changes between the two, a pull down puts the picture back where it came from.
struct ChatImageViewer: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    let initial: ChatImageReference
    let gallery: [ChatImageReference]?
    @State private var selection: String
    @State private var items: [ChatImageReference] = []
    @State private var owner = ""
    @State private var controls = true
    @State private var hidesStatus = false
    @State private var zoomed = false
    @State private var comparing = false
    @State private var work: Work?
    @State private var notice: String?
    @State private var geometry: AppWindowGeometry?
    @State private var shareFile: URL?
    @State private var sharing = false
    @State private var exporting = false
    @State private var exportDocument: ImageExportDocument?
    @State private var editing: RemoteImage?
    @State private var info: RemoteImage?
    @State private var reported: RemoteImage?
    @State private var confirmsDelete = false
    @State private var photosDenied = false
    @State private var safeArea = EdgeInsets()

    private enum Work: Equatable { case saving, saved, sharing, other }

    init(initial: ChatImageReference, gallery: [ChatImageReference]? = nil) {
        self.initial = initial
        self.gallery = gallery
        _selection = State(initialValue: initial.id)
    }

    private var current: ChatImageReference { items.first { $0.id == selection } ?? initial }
    private var remote: RemoteImage? { if case .remote(let image) = current { image } else { nil } }
    private var found: FoundImage? { if case .found(let image) = current { image } else { nil } }
    private var index: Int { items.firstIndex { $0.id == selection } ?? 0 }
    /// The picture this one was made from, when it can be shown.
    private var before: RemoteImage? {
        guard let parent = remote?.parentId else { return nil }
        for case .remote(let image) in items where image.id == parent { return image }
        return RemoteImage(id: parent)
    }
    /// The answer this picture belongs to, when it can be made again from here.
    private var answer: UUID? {
        guard let remote, model.openImageTask == nil, !model.isGeneratingInOpenConversation else { return nil }
        return model.conversation?.messages.first { $0.isPictureOnly && $0.imageTasks?.last?.result?.id == remote.id }?.id
    }
    private var showsStrip: Bool { items.count > 1 && !typeSize.isAccessibilitySize }
    /// Nothing is above the buttons on iPhone Duo held across, where the clock is at the side.
    private var topSpace: CGFloat { geometry?.sideRail != nil ? AppSideRail.margin : 4 }
    private var margins: UIEdgeInsets {
        UIEdgeInsets(top: safeArea.top + topSpace + 54, left: 0, bottom: safeArea.bottom + 10 + 48 + (showsStrip ? 14 + 48 : 0) + 12, right: 0)
    }
    private var motion: Animation { reduceMotion ? .easeOut(duration: 0.1) : .easeInOut(duration: 0.22) }

    var body: some View {
        ZStack {
            (controls ? CoveyColor.chatCanvas : .black).ignoresSafeArea()
            TabView(selection: $selection) {
                ForEach(Array(items.enumerated()), id: \.element.id) { position, item in
                    ImageViewerPage(reference: item, isActive: abs(position - index) <= 1,
                                    before: item.id == selection && comparing ? before : nil, margins: controls ? margins : .zero, onTap: toggleControls) { larger in
                        guard item.id == selection else { return }
                        zoomed = larger
                    }
                    .tag(item.id)
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .ignoresSafeArea()
            .accessibilityIdentifier("image-viewer-gallery")
            if controls {
                shade.opacity(zoomed ? 1 : 0).animation(motion, value: zoomed).transition(.opacity)
                chrome.transition(.opacity)
                    .background { GeometryReader { area in Color.clear.onChange(of: area.safeAreaInsets, initial: true) { _, insets in safeArea = insets } } }
            }
            if let notice {
                Text(notice).font(.subheadline.weight(.medium)).multilineTextAlignment(.center).foregroundStyle(CoveyColor.ink)
                    .padding(.horizontal, 18).padding(.vertical, 12)
                    .coveyGlass(.regular, in: Capsule())
                    .frame(maxWidth: 320).frame(maxHeight: .infinity, alignment: .top).padding(.top, 72)
                    .allowsHitTesting(false).transition(.opacity).accessibilityIdentifier("image-viewer-notice")
            }
        }
        .background(WindowGeometryReader { geometry = $0 }.frame(width: 0, height: 0))
        .statusBarHidden(hidesStatus)
        .persistentSystemOverlays(controls ? .automatic : .hidden)
        .interactiveDismissDisabled(zoomed || comparing)
        .modifier(ImageZoomDestination(id: selection))
        .onAppear {
            owner = model.owner
            var all = gallery ?? model.conversationImages
            if !all.contains(where: { $0.id == initial.id }) { all.append(initial) }
            var seen = Set<String>()
            items = all.filter { seen.insert($0.id).inserted }
        }
        .onChange(of: selection) { _, _ in zoomed = false; comparing = false; if work == .saved { work = nil } }
        .task(id: notice) {
            guard let notice else { return }
            UIAccessibility.post(notification: .announcement, argument: notice)
            do { try await Task.sleep(for: .seconds(2.6)) } catch { return }
            withAnimation(motion) { self.notice = nil }
        }
        .onChange(of: model.owner) { _, _ in dismiss() }
        .onChange(of: model.canUseAccount) { _, allowed in if !allowed { dismiss() } }
        .sheet(isPresented: $sharing, onDismiss: cleanupShare) { if let shareFile { ImageShareSheet(url: shareFile) { sharing = false } } }
        .fileExporter(isPresented: $exporting, document: exportDocument, contentType: exportDocument?.type ?? .jpeg, defaultFilename: "Covey-image") { result in
            switch result {
            case .success: show(L10n.text("已保存"))
            case .failure(let error): if (error as NSError).code != NSUserCancelledError { model.show(error) }
            }
            exportDocument = nil
        }
        .onDisappear { if !sharing { cleanupShare() } }
        .fullScreenCover(item: $editing) { image in ImageEditorView(image: image) { dismiss() }.environmentObject(model) }
        .sheet(item: $info) { ImageInfoView(image: $0).environmentObject(model) }
        .fullScreenCover(item: $reported) { PictureReportView(image: $0) { show(L10n.text("举报已提交")) }.environmentObject(model) }
        .alert(L10n.text("删除这张图片？"), isPresented: $confirmsDelete, presenting: remote) { image in
            Button(L10n.text("删除"), role: .destructive) { CoveyHaptics.play(.deleted); delete(image) }
            Button(L10n.text("取消"), role: .cancel) {}
        } message: { _ in Text(L10n.text("图片会从所有对话和设备中永久删除，无法恢复。")) }
        .alert(L10n.text("无法保存到相册"), isPresented: $photosDenied) {
            Button(L10n.text("打开设置")) { if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) } }
            Button(L10n.text("取消"), role: .cancel) {}
        } message: { Text(L10n.text("请在系统设置中允许 Covey 添加照片，然后再保存一次。")) }
    }

    // MARK: Controls

    /// An enlarged picture runs under the controls; the page's own colour behind them keeps them readable over snow or night.
    private var shade: some View {
        VStack(spacing: 0) {
            LinearGradient(stops: [.init(color: CoveyColor.chatCanvas.opacity(0.85), location: 0), .init(color: CoveyColor.chatCanvas.opacity(0.7), location: 0.55),
                                   .init(color: CoveyColor.chatCanvas.opacity(0), location: 1)], startPoint: .top, endPoint: .bottom)
                .frame(height: margins.top + 44)
            Spacer(minLength: 0)
            LinearGradient(stops: [.init(color: CoveyColor.chatCanvas.opacity(0), location: 0), .init(color: CoveyColor.chatCanvas.opacity(0.7), location: 0.45),
                                   .init(color: CoveyColor.chatCanvas.opacity(0.85), location: 1)], startPoint: .top, endPoint: .bottom)
                .frame(height: margins.bottom + 44)
        }
        .ignoresSafeArea().allowsHitTesting(false).accessibilityHidden(true)
    }

    private var chrome: some View {
        let clearance = geometry?.isExpandedPhone == true ? geometry?.headerClearance(columnStart: 0, columnWidth: geometry?.width ?? 0) : nil
        return VStack(spacing: 0) {
            HStack(spacing: 12) {
                Button { dismiss() } label: { CoveyGlyph(name: .close) }
                    .buttonStyle(ChromeButtonStyle())
                    .accessibilityLabel(L10n.text("关闭")).accessibilityIdentifier("image-viewer-close")
                    .keyboardShortcut(.cancelAction)
                Spacer(minLength: 0)
                moreMenu
            }
            .overlay { caption }
            .padding(.leading, max(0, CGFloat(clearance?.leading ?? 0) - safeArea.leading)).padding(.trailing, max(0, CGFloat(clearance?.trailing ?? 0) - safeArea.trailing))
            Spacer(minLength: 0)
            VStack(spacing: 14) {
                if showsStrip { ImageFilmstrip(items: items, selection: $selection) }
                toolbar
            }
        }
        .padding(.horizontal, CoveyLayout.headerInset)
        .padding(.top, topSpace).padding(.bottom, 10)
        .foregroundStyle(CoveyColor.ink)
    }

    private var caption: some View {
        VStack(spacing: 1) {
            if comparing { Text(L10n.text("修改前")).font(.subheadline.weight(.semibold)) }
            else {
                if items.count > 1 {
                    Text("\(index + 1) / \(items.count)").font(.subheadline.weight(.semibold).monospacedDigit()).accessibilityIdentifier("image-viewer-counter")
                }
                if let found, !found.title.isEmpty { Text(found.title).font(.caption).lineLimit(1).foregroundStyle(zoomed ? CoveyColor.ink : CoveyColor.stone) }
                // The mark in the picture's corner is out of sight once enlarged.
                if remote?.aiGenerated == true, zoomed || remote?.visibleLabel != true { Text(L10n.text("AI 生成")).font(.caption).foregroundStyle(zoomed ? CoveyColor.ink : CoveyColor.stone) }
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .padding(.horizontal, 60)
        .allowsHitTesting(false)
    }

    /// Sharing under one thumb, saving under the other, changing the picture in between.
    private var toolbar: some View {
        CoveyGlassContainer(spacing: 12) {
            HStack(spacing: 12) {
                round(L10n.text("分享图片"), "image-viewer-share", busy: work == .sharing, action: share) { Image(systemName: "square.and.arrow.up") }
                Spacer(minLength: 0)
                if let remote, remote.deleted != true {
                    HStack(spacing: 0) {
                        if before != nil { compareButton }
                        if !model.isTemporaryChat, model.selectedImageModel?.canEdit == true, model.openImageTask == nil {
                            Button { editing = remote } label: {
                                Label { Text(L10n.text("编辑")).font(.body.weight(.medium)) } icon: { CoveyGlyph(name: .compose, size: 21) }
                                    .labelStyle(.titleAndIcon).padding(.horizontal, 18).frame(minHeight: 48).contentShape(Capsule())
                            }
                            .accessibilityIdentifier("image-viewer-edit")
                        }
                    }
                    .lineLimit(1).minimumScaleFactor(0.75).dynamicTypeSize(...DynamicTypeSize.accessibility1)
                    .buttonStyle(ComposerButtonStyle())
                    .coveyGlass(.regular.interactive(), in: Capsule())
                } else if let found, let page = found.pageURL {
                    Button { openURL(page) } label: {
                        Label { Text(found.siteName).font(.body.weight(.medium)) } icon: { Image(systemName: "safari") }
                            .labelStyle(.titleAndIcon).padding(.horizontal, 18).frame(minHeight: 48).contentShape(Capsule())
                    }
                    .lineLimit(1).dynamicTypeSize(...DynamicTypeSize.accessibility1)
                    .buttonStyle(ComposerButtonStyle())
                    .coveyGlass(.regular.interactive(), in: Capsule())
                    .accessibilityLabel(L10n.text("打开来源网页：\(found.siteName)")).accessibilityRemoveTraits(.isButton).accessibilityAddTraits(.isLink)
                    .accessibilityIdentifier("image-viewer-source")
                }
                Spacer(minLength: 0)
                round(work == .saved ? L10n.text("已保存到相册") : L10n.text("保存到相册"), "image-viewer-save", busy: work == .saving, action: savePhoto) {
                    Image(systemName: work == .saved ? "checkmark" : "arrow.down.to.line").contentTransition(.symbolEffect(.replace))
                }
            }
        }
        .frame(maxWidth: 520)
    }

    private func round<Icon: View>(_ label: String, _ id: String, busy: Bool, action: @escaping () -> Void, @ViewBuilder icon: () -> Icon) -> some View {
        Button { action() } label: {
            ZStack { if busy { ProgressView() } else { icon() } }
                .font(.system(size: 19)).frame(width: 48, height: 48).contentShape(Circle())
        }
        .buttonStyle(ComposerButtonStyle())
        .coveyGlass(.regular.interactive(), in: Circle())
        .disabled(work != nil && work != .saved)
        .accessibilityLabel(label).accessibilityIdentifier(id)
    }

    /// Held down it shows the picture before the change. For assistive technology it is a switch.
    private var compareButton: some View {
        Image(systemName: "square.split.2x1").font(.system(size: 19))
            .frame(width: 52, height: 48).contentShape(Rectangle())
            .opacity(comparing ? 0.5 : 1)
            .gesture(DragGesture(minimumDistance: 0)
                .onChanged { _ in if !comparing { withAnimation(motion) { comparing = true } } }
                .onEnded { _ in withAnimation(motion) { comparing = false } })
            .accessibilityElement()
            .accessibilityLabel(L10n.text("按住查看修改前"))
            .accessibilityAddTraits(comparing ? [.isButton, .isSelected] : .isButton)
            .accessibilityAction { comparing.toggle() }
            .accessibilityIdentifier("image-viewer-compare")
    }

    private var moreMenu: some View {
        Menu {
            Button(L10n.text("复制图片"), systemImage: "doc.on.doc") { perform(.other) { ImageExport.copy($0); show($1 ? L10n.text("已复制。这张图片较早生成，仍带有水印。") : L10n.text("已复制")) } }
            Button(L10n.text("存储到文件"), systemImage: "folder") { perform(.other) { exportDocument = ImageExportDocument(data: $0); exporting = true; if $1 { show(L10n.text("这张图片较早生成，仍带有水印。")) } } }
            if let remote {
                if let prompt = remote.prompt, !prompt.isEmpty {
                    Button(L10n.text("复制描述"), systemImage: "text.quote") { UIPasteboard.general.string = prompt; show(L10n.text("已复制")) }
                }
                Divider()
                if let answer {
                    Button(L10n.text("重新生成"), systemImage: "arrow.clockwise") { model.regenerateImage(message: answer); dismiss() }
                }
                Button(L10n.text("图片信息"), systemImage: "info.circle") { info = remote }
                if remote.aiGenerated == true {
                    Button(L10n.text("举报图片"), systemImage: "exclamationmark.bubble") { reported = remote }
                }
                Button(L10n.text("删除图片"), systemImage: "trash", role: .destructive) { confirmsDelete = true }
            }
        } label: {
            Image(systemName: "ellipsis").font(.system(size: 18)).frame(width: CoveyLayout.headerControlSize, height: CoveyLayout.headerControlSize)
                .contentShape(Circle()).coveyGlass(.regular.interactive(), in: Circle())
        }
        .buttonStyle(.plain)
        .disabled(work != nil && work != .saved)
        .accessibilityLabel(L10n.text("更多选项")).accessibilityIdentifier("image-viewer-more")
    }

    private func toggleControls() {
        withAnimation(motion) { controls.toggle() }
        if !controls { withAnimation(motion) { hidesStatus = true } }
        else {
            // The system picks black or white from what is behind the status bar as it appears, and black is still fading then.
            Task { try? await Task.sleep(for: .milliseconds(300)); if controls { withAnimation(motion) { hidesStatus = false } } }
        }
    }
    private func show(_ text: String) { withAnimation(motion) { notice = text } }

    // MARK: Actions

    /// Works on the file as it may leave the app, and whether it still has a watermark nobody wanted.
    private func perform(_ kind: Work, _ action: @escaping @MainActor (Data, Bool) async throws -> Void) {
        guard work == nil || work == .saved, model.canUseAccount else { return }
        let picture = current, requestedOwner = owner
        work = kind
        Task { @MainActor in
            do {
                let file = try await model.exportedImage(picture)
                guard model.owner == requestedOwner, model.canUseAccount else { return }
                try await action(file.data, file.stillMarked)
            } catch { if model.owner == requestedOwner { model.show(error) } }
            if work == kind { work = nil }
        }
    }

    private func share() {
        perform(.sharing) { data, marked in
            cleanupShare()
            if marked { show(L10n.text("这张图片较早生成，仍带有水印。")) }
            shareFile = try ImageExport.file(data); sharing = true
        }
    }

    private func cleanupShare() {
        if let shareFile { try? FileManager.default.removeItem(at: shareFile.deletingLastPathComponent()) }
        shareFile = nil
    }

    private func savePhoto() {
        perform(.saving) { data, marked in
            let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
            guard status == .authorized || status == .limited else { photosDenied = true; return }
            try await ImageExport.saveToPhotos(data)
            withAnimation(motion) { work = .saved }
            show(marked ? L10n.text("已保存。这张图片较早生成，仍带有水印。") : L10n.text("已保存到相册"))
        }
    }

    /// Goes on to the neighbouring picture; closes only after the last one.
    private func delete(_ image: RemoteImage) {
        work = .other
        Task { @MainActor in
            defer { work = nil }
            do {
                try await model.deleteImage(image.id)
                let position = index
                guard items.count > 1 else { dismiss(); return }
                let next = items[position == items.count - 1 ? position - 1 : position + 1].id
                withAnimation(motion) { selection = next }
                items.removeAll { $0.id == ChatImageReference.remote(image).id }
                show(L10n.text("图片已删除"))
            } catch { model.show(error) }
        }
    }
}

/// Every picture of the conversation in a row, versions included; the one on screen stands out and stays in the middle.
private struct ImageFilmstrip: View {
    let items: [ChatImageReference]
    @Binding var selection: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 6) {
                    ForEach(Array(items.enumerated()), id: \.element.id) { position, item in
                        let selected = item.id == selection
                        Button {
                            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.25)) { selection = item.id }
                        } label: {
                            Thumbnail(reference: item)
                                .frame(width: 38, height: 48)
                                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                                .overlay { RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(CoveyColor.ink, lineWidth: selected ? 2 : 0) }
                                .opacity(selected ? 1 : 0.6)
                                .frame(minWidth: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(L10n.text("第 \(position + 1) 张图片"))
                        .accessibilityAddTraits(selected ? .isSelected : [])
                        .accessibilityIdentifier("image-viewer-strip-\(position)")
                    }
                }
                .padding(.horizontal, 4)
            }
            .frame(height: 48)
            .defaultScrollAnchor(.center, for: .alignment)
            .onChange(of: selection, initial: true) { old, new in
                withAnimation(old == new || reduceMotion ? nil : .easeInOut(duration: 0.25)) { proxy.scrollTo(new, anchor: .center) }
            }
        }
    }

    private struct Thumbnail: View {
        @EnvironmentObject private var model: AppModel
        let reference: ChatImageReference
        @State private var picture: UIImage?
        var body: some View {
            Skeleton(radius: 0, waits: true)
                .overlay { if let picture { Image(uiImage: picture).resizable().scaledToFill() } }
                .task(id: model.owner + reference.id) {
                    picture = try? await ImageThumbnails.shared.image(model.owner + reference.id + "strip", pixels: 160) { try await model.imagePreviewData(reference) }
                }
        }
    }
}

/// One picture: what is already here at once, the original in its place when it arrives.
private struct ImageViewerPage: View {
    @EnvironmentObject private var model: AppModel
    let reference: ChatImageReference
    let isActive: Bool
    /// Shown over the picture while the person compares.
    let before: RemoteImage?
    let margins: UIEdgeInsets
    var onTap: () -> Void
    var onZoom: (Bool) -> Void
    @State private var image: UIImage?
    @State private var earlier: UIImage?
    @State private var problem: AppErrorText?
    @State private var attempt = 0

    private var label: String {
        if case .remote(let remote) = reference, let prompt = remote.prompt, !prompt.isEmpty { return L10n.text("图片：\(prompt)") }
        if case .found(let found) = reference, !found.title.isEmpty { return L10n.text("图片：\(found.title)") }
        return L10n.text("图片预览")
    }

    var body: some View {
        ZStack {
            if let image {
                ZoomableChatImage(image: image, label: label, margins: margins, onTap: onTap, onZoom: onZoom)
                    .opacity(before != nil && earlier != nil ? 0 : 1)
                if before != nil, let earlier {
                    Image(uiImage: earlier).resizable().scaledToFit()
                        .padding(.top, margins.top).padding(.bottom, margins.bottom)
                        .allowsHitTesting(false).transition(.opacity)
                }
            } else if let problem {
                ContentUnavailableView {
                    Label(problem.title, systemImage: "photo")
                } description: {
                    if let message = problem.message { Text(message) }
                } actions: {
                    if problem.canRetry { Button(L10n.text("重试")) { attempt += 1 }.buttonStyle(.bordered).accessibilityIdentifier("image-viewer-retry") }
                }
                .contentShape(Rectangle()).onTapGesture(perform: onTap)
            } else { ProgressView() }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .ignoresSafeArea()
        .task(id: model.owner + reference.id + (isActive ? ":load" : ":idle") + String(attempt)) { await load() }
        .task(id: before?.id) {
            guard let before else { return }
            let key = model.owner + before.id
            earlier = try? await ImageThumbnails.shared.image(key + "before", pixels: 2_048) { try await model.remoteImageData(before.id, .preview) }
        }
    }

    private func load() async {
        guard isActive else { image = nil; return }
        let owner = model.owner
        problem = nil
        for (name, pixels, data) in [("shown", 1_280, model.imagePreviewData), ("full", 4_096, model.imageData)] {
            do {
                let picture = try await ImageThumbnails.shared.image(owner + reference.id + name, pixels: pixels) { [reference] in try await data(reference) }
                guard model.owner == owner, model.canUseAccount, !Task.isCancelled else { return }
                image = picture
            } catch {
                // With something to look at, a missing original is not worth a message; saving it would say why.
                guard image == nil, !Task.isCancelled, model.owner == owner else { return }
                if case .found = reference, case ChatError.http(let status, _, _) = error, [404, 410].contains(status) {
                    problem = AppErrorText(L10n.text("图片链接已过期"), L10n.text("重新生成回答可以再次搜索。"))
                } else if case ChatError.http(404, _, _) = error { problem = AppErrorText(L10n.text("图片已删除"), L10n.text("这张图片已在某台设备上删除。")) }
                else if case .generated = reference, !(error is URLError) { problem = AppErrorText(L10n.text("无法打开这张图片"), L10n.text("图片可能已损坏，或已从此设备删除。")) }
                else { problem = AppErrorText(error) }
                return
            }
        }
    }
}

private struct ZoomableChatImage: UIViewRepresentable {
    let image: UIImage
    let label: String
    /// Taken by the controls while they show. The picture rests between them and fills the screen without them.
    let margins: UIEdgeInsets
    var onTap: () -> Void
    var onZoom: (Bool) -> Void
    func makeUIView(context: Context) -> ZoomImageScrollView {
        let view = ZoomImageScrollView(); view.setImage(image); updateUIView(view, context: context); return view
    }
    func updateUIView(_ view: ZoomImageScrollView, context: Context) {
        view.onTap = onTap; view.onZoom = onZoom
        if view.imageView.accessibilityLabel != label { view.imageView.accessibilityLabel = label }
        if view.imageView.image !== image { view.setImage(image) }
        view.setMargins(margins, animated: context.transaction.animation != nil)
    }
}

private final class ZoomImageScrollView: UIScrollView, UIScrollViewDelegate {
    let imageView = UIImageView()
    var onTap: (() -> Void)?
    /// Told when the picture becomes larger than the screen, and when it fits again.
    var onZoom: ((Bool) -> Void)?
    private var zoomed = false
    private var measuredSize = CGSize.zero
    private var margins = UIEdgeInsets.zero
    /// The controls came or went while the picture was enlarged.
    private var refits = false
    override init(frame: CGRect) {
        super.init(frame: frame)
        delegate = self; minimumZoomScale = 1; maximumZoomScale = 5
        showsHorizontalScrollIndicator = false; showsVerticalScrollIndicator = false
        contentInsetAdjustmentBehavior = .never; backgroundColor = .clear
        // At rest a drag belongs to the pages and to the pull that closes them, so this view takes none.
        panGestureRecognizer.isEnabled = false
        imageView.contentMode = .scaleAspectFit; imageView.isAccessibilityElement = true
        imageView.accessibilityIdentifier = "image-viewer-image"
        addSubview(imageView)
        let double = UITapGestureRecognizer(target: self, action: #selector(doubleTap(_:))); double.numberOfTapsRequired = 2
        let single = UITapGestureRecognizer(target: self, action: #selector(singleTap)); single.require(toFail: double)
        addGestureRecognizer(single); addGestureRecognizer(double)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    func setImage(_ image: UIImage) {
        let shape = imageView.image.map { $0.size.width / max(1, $0.size.height) }
        imageView.image = image
        // A sharper copy of the same picture keeps the zoom.
        if let shape, abs(shape - image.size.width / max(1, image.size.height)) < 0.01 { return }
        measuredSize = .zero; setNeedsLayout()
    }
    override func layoutSubviews() {
        super.layoutSubviews()
        if bounds.size != measuredSize, bounds.width > 0, bounds.height > 0 { measuredSize = bounds.size; fit() }
        centerImage()
    }
    private func fit() {
        guard let image = imageView.image else { return }
        zoomScale = 1
        let room = bounds.inset(by: margins).size
        let scale = min(room.width / image.size.width, room.height / image.size.height)
        guard scale > 0 else { return }
        let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        imageView.frame = CGRect(origin: .zero, size: size); contentSize = size
    }
    /// Leaves an enlarged picture alone; it settles between the new margins once it is back to its own size.
    func setMargins(_ value: UIEdgeInsets, animated: Bool) {
        guard value != margins else { return }
        margins = value
        guard measuredSize != .zero else { return }
        guard zoomScale <= 1.01 else { refits = true; return }
        refit(animated: animated)
    }
    private func refit(animated: Bool) {
        refits = false
        let change = { self.fit(); self.centerImage(); self.contentOffset = CGPoint(x: -self.contentInset.left, y: -self.contentInset.top) }
        if animated, !UIAccessibility.isReduceMotionEnabled { UIView.animate(withDuration: 0.22, delay: 0, options: [.curveEaseInOut, .beginFromCurrentState], animations: change) } else { change() }
    }
    func viewForZooming(in scrollView: UIScrollView) -> UIView? { imageView }
    func scrollViewWillBeginZooming(_ scrollView: UIScrollView, with view: UIView?) { panGestureRecognizer.isEnabled = true }
    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) { settleZoom() }
    func scrollViewDidZoom(_ scrollView: UIScrollView) { centerImage(); if !isZooming { settleZoom() } }
    private func settleZoom() {
        let now = zoomScale > 1.01
        if panGestureRecognizer.isEnabled != now { panGestureRecognizer.isEnabled = now }
        guard now != zoomed else { return }
        zoomed = now
        if !now, refits { refit(animated: true) }
        onZoom?(now)
    }
    private func centerImage() {
        let horizontal = max(0, (bounds.width - contentSize.width) / 2)
        // Between the controls at rest, and towards the middle of the screen as it grows.
        let lean = (margins.top - margins.bottom) / 2 * max(0, 1 - (zoomScale - 1) * 2)
        let vertical = max(0, (bounds.height - contentSize.height) / 2), top = max(0, vertical + (vertical > 0 ? lean : 0))
        let insets = UIEdgeInsets(top: top, left: horizontal, bottom: max(0, vertical * 2 - top), right: horizontal)
        if contentInset != insets { contentInset = insets }
        imageView.accessibilityValue = "\(Int(zoomScale * 100))%"
    }
    @objc private func singleTap() { onTap?() }
    @objc private func doubleTap(_ tap: UITapGestureRecognizer) {
        let target: CGFloat = zoomScale > 1.05 ? 1 : 2.5
        let point = tap.location(in: imageView), size = CGSize(width: bounds.width / target, height: bounds.height / target)
        zoom(to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width, height: size.height), animated: !UIAccessibility.isReduceMotionEnabled)
    }
}

struct ImageShareSheet: UIViewControllerRepresentable {
    let url: URL
    var completion: () -> Void
    func makeUIViewController(context: Context) -> UIActivityViewController {
        let view = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        view.view.accessibilityIdentifier = "image-share-sheet"
        view.completionWithItemsHandler = { _, _, _, _ in completion() }
        return view
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

private struct ImageExportDocument: FileDocument {
    static var readableContentTypes: [UTType] { [.jpeg, .png] }
    let data: Data
    var type: UTType { ImageExport.type(of: data) }
    init(data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws { data = configuration.file.regularFileContents ?? Data() }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}
