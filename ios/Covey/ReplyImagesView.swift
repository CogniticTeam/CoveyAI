import SwiftUI

/// The pictures an image search found, above the reply. Six at most; the viewer has the rest.
struct ReplyImagesView: View, Equatable {
    let search: ReplyImageSearch
    let streaming: Bool
    @State private var viewing: FoundImage?
    /// The service has already dropped the links.
    @State private var gone = false

    nonisolated static func == (first: Self, second: Self) -> Bool { first.search == second.search && first.streaming == second.streaming }

    private static let shown = 6
    private static let columns = Array(repeating: GridItem(.flexible(), spacing: 6), count: 3)

    var body: some View {
        switch search.phase {
        case .searching:
            // A reply that was cut off during the search has nothing to show for it.
            if streaming {
                VStack(alignment: .leading, spacing: 10) {
                    // The line stands where the reply will start, so the pictures come in exactly over their placeholders.
                    SkeletonGroup(label: L10n.text("正在搜索图片…")) { grid { ForEach(0..<Self.shown, id: \.self) { _ in Skeleton(radius: 12).aspectRatio(1, contentMode: .fit) } } }
                    line(L10n.text("正在搜索图片…"), "magnifyingglass").accessibilityHidden(true)
                }
                .accessibilityIdentifier("reply-images-searching")
            }
        case .failed:
            line(explanation, "exclamationmark.circle").accessibilityIdentifier("reply-images-failed")
        case .complete where search.images.isEmpty:
            line(L10n.text("没有找到相关图片"), "photo").accessibilityIdentifier("reply-images-empty")
        case .complete where gone || search.isExpired():
            line(L10n.text("图片链接已过期，重新生成回答可以再次搜索。"), "photo").accessibilityIdentifier("reply-images-expired")
        case .complete:
            grid {
                ForEach(Array(search.images.prefix(Self.shown).enumerated()), id: \.element.id) { position, image in
                    FoundImageTile(image: image, more: position == Self.shown - 1 ? search.images.count - Self.shown : 0, position: position + 1, total: search.images.count,
                                   expired: { gone = true }) { viewing = image }
                }
            }
            .accessibilityElement(children: .contain).accessibilityLabel(L10n.text("图片搜索结果"))
            .accessibilityIdentifier("reply-images")
            .fullScreenCover(item: $viewing) { ChatImageViewer(initial: .found($0), gallery: search.images.map(ChatImageReference.found)) }
        }
    }

    private func grid<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        LazyVGrid(columns: Self.columns, spacing: 6, content: content).frame(maxWidth: 480, alignment: .leading)
    }

    private func line(_ text: String, _ symbol: String) -> some View {
        Label { Text(text).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: symbol).accessibilityHidden(true) }
            .font(.subheadline).foregroundStyle(CoveyColor.stone)
    }

    private var explanation: String {
        switch search.failure {
        case .offline: L10n.text("没有搜索图片：网络已断开。")
        case .busy: L10n.text("没有搜索图片：请求过于频繁，请稍后重试。")
        case .blocked: L10n.text("没有搜索图片：内容未通过安全检查。")
        case .tooLarge: L10n.text("没有搜索图片：图片过大。")
        case .unreadable: L10n.text("没有搜索图片：无法读取这张图片。")
        case .unavailable, nil: L10n.text("没有搜索图片：服务暂时不可用。")
        }
    }
}

private struct FoundImageTile: View {
    @EnvironmentObject private var model: AppModel
    let image: FoundImage
    /// How many further pictures the last tile stands for.
    let more: Int
    let position: Int
    let total: Int
    let expired: () -> Void
    let open: () -> Void
    @State private var picture: UIImage?
    @State private var failed = false

    private var reference: ChatImageReference { .found(image) }

    var body: some View {
        Button(action: open) {
            Skeleton(radius: 12, waits: true).opacity(failed || picture != nil ? 0 : 1)
                .aspectRatio(1, contentMode: .fit)
                .overlay {
                    if let picture { Image(uiImage: picture).resizable().scaledToFill().transition(.opacity) }
                    else if failed { CoveyColor.line.opacity(0.4).overlay { Image(systemName: "photo").font(.title3).foregroundStyle(CoveyColor.stone) } }
                }
                .overlay {
                    if more > 0 {
                        Color.black.opacity(0.45).overlay { Text(verbatim: "+\(more)").font(.title3.weight(.semibold).monospacedDigit()).foregroundStyle(.white) }
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay { RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(CoveyColor.line, lineWidth: 0.5) }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .modifier(ImageZoomSource(id: reference.id, radius: 12))
        .accessibilityLabel(image.title.isEmpty ? L10n.text("第 \(position) 张图片") : L10n.text("图片：\(image.title)"))
        .accessibilityValue([image.siteName, "\(position) / \(total)"].filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityAddTraits(.isImage)
        .accessibilityIdentifier("reply-image-\(position)")
        .task(id: model.owner + reference.id) {
            let owner = model.owner
            do {
                let loaded = try await ImageThumbnails.shared.image(owner + reference.id + "tile", pixels: 480) { [reference] in try await model.imagePreviewData(reference) }
                guard owner == model.owner else { return }
                withAnimation(.easeOut(duration: 0.2)) { picture = loaded }
            } catch {
                guard !Task.isCancelled, owner == model.owner else { return }
                if case ChatError.http(410, _, _) = error { expired() } else { failed = true }
            }
        }
        .onChange(of: model.owner) { _, _ in picture = nil }
    }
}
