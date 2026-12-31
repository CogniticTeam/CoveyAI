import PDFKit
import SwiftUI
import UIKit
import VisionKit

/// Apple's document scanner: finds the edges, straightens the page and takes any number of pages.
struct DocumentScanner: UIViewControllerRepresentable {
    /// nil when the person cancelled.
    var completion: (Result<ScannedPages?, Error>) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(completion: completion) }
    func makeUIViewController(context: Context) -> VNDocumentCameraViewController {
        let scanner = VNDocumentCameraViewController()
        scanner.delegate = context.coordinator
        return scanner
    }
    func updateUIViewController(_ controller: VNDocumentCameraViewController, context: Context) {}

    final class Coordinator: NSObject, VNDocumentCameraViewControllerDelegate {
        let completion: (Result<ScannedPages?, Error>) -> Void
        init(completion: @escaping (Result<ScannedPages?, Error>) -> Void) { self.completion = completion }
        func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
            completion(.success(scan.pageCount > 0 ? ScannedPages(scan) : nil))
        }
        func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) { completion(.success(nil)) }
        func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: Error) { completion(.failure(error)) }
    }
}

/// The scanner's pages, each taken from the system only when it is needed. Read by one task at a time.
final class ScannedPages: @unchecked Sendable {
    private let scan: VNDocumentCameraScan
    let count: Int

    init(_ scan: VNDocumentCameraScan) { self.scan = scan; count = scan.pageCount }

    /// Upright, and no larger than recognition needs.
    func image(_ index: Int) -> CGImage? {
        guard index < count else { return nil }
        let page = scan.imageOfPage(at: index)
        let width = page.size.width * page.scale, height = page.size.height * page.scale
        guard width >= 1, height >= 1 else { return nil }
        let scale = min(1, 3_000 / max(width, height))
        let size = CGSize(width: max(1, (width * scale).rounded()), height: max(1, (height * scale).rounded()))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1; format.opaque = true; format.preferredRange = .standard
        return UIGraphicsImageRenderer(size: size, format: format).image { _ in page.draw(in: CGRect(origin: .zero, size: size)) }.cgImage
    }

    /// Text recognition is refused while the app is in the background; the scan goes on when it is back.
    static func waitForForeground() async throws {
        while await UIApplication.shared.applicationState == .background { try await Task.sleep(for: .milliseconds(300)) }
        try Task.checkCancellation()
    }
}

/// Stands in the draft while the pages are read.
struct ScanProgressCard: View {
    @EnvironmentObject private var model: AppModel
    let progress: ScanProgress

    var body: some View {
        HStack(spacing: 6) {
            HStack(spacing: 10) {
                ProgressView().controlSize(.small).frame(width: 42, height: 42)
                Text(L10n.text("正在识别 \(String(progress.page))/\(String(progress.count))"))
                    .font(.subheadline).foregroundStyle(CoveyColor.stone).monospacedDigit().lineLimit(1)
                    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
            }
            .padding(.leading, 6)
            .frame(height: 54)
            .accessibilityElement(children: .combine)
            Button { model.cancelScan() } label: {
                Image(systemName: "xmark").font(.system(size: 12, weight: .semibold)).foregroundStyle(CoveyColor.stone)
                    .frame(width: 36, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityLabel(L10n.text("取消"))
        }
        .padding(6)
        .background(CoveyColor.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(CoveyColor.line.opacity(0.7), lineWidth: 0.5) }
        .accessibilityIdentifier("scan-progress")
    }
}

/// A scan in the draft or in a sent message: its first page, how long it is, and what could not be read.
struct ScanLabel: View {
    let attachment: ChatAttachment
    let scan: ScanInfo
    let firstPage: UIImage?

    static func details(_ scan: ScanInfo) -> String {
        let pages = L10n.text("\(scan.pages) 页")
        if !scan.hasText { return pages + " · " + L10n.text("未识别到文字") }
        return scan.unread.isEmpty ? pages : pages + " · " + L10n.text("\(scan.unread.count) 页没有文字")
    }

    var body: some View {
        HStack(spacing: 10) {
            Group {
                if let firstPage { Image(uiImage: firstPage).resizable().scaledToFill() }
                else { Image(systemName: "doc.viewfinder").font(.system(size: 18, weight: .medium)).foregroundStyle(CoveyColor.stone) }
            }
            .frame(width: 42, height: 54).background(CoveyColor.mist.opacity(0.5))
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text((attachment.name as NSString).deletingPathExtension).font(.subheadline.weight(.medium)).foregroundStyle(CoveyColor.ink)
                Text(Self.details(scan)).font(.caption).foregroundStyle(CoveyColor.stone).monospacedDigit()
            }
            .lineLimit(1)
            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
            .frame(maxWidth: 190, alignment: .leading)
            .fixedSize(horizontal: true, vertical: false)
        }
        .padding(.trailing, 8)
        .frame(height: 54)
    }
}

/// The pages as they were scanned, and the text that was recognized on them.
struct ScanPreview: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let attachment: ChatAttachment
    @State private var showsText = false
    @State private var document: PDFDocument?
    @State private var pages: [ScannedDocument.Page] = []

    var body: some View {
        NavigationStack {
            Group {
                if let document {
                    if showsText { text } else { ScanPages(document: document).ignoresSafeArea(edges: .bottom) }
                } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
            }
            .background(CoveyColor.paper)
            .safeAreaInset(edge: .top, spacing: 0) {
                Picker(L10n.text("预览"), selection: $showsText) {
                    Text(L10n.text("页面")).tag(false)
                    Text(L10n.text("识别的文字")).tag(true)
                }
                .pickerStyle(.segmented).labelsHidden()
                .frame(maxWidth: 420).padding(.horizontal, 20).padding(.vertical, 10)
                .frame(maxWidth: .infinity).background(CoveyColor.paper)
            }
            .navigationTitle((attachment.name as NSString).deletingPathExtension).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }
                        .buttonStyle(ChromeButtonStyle()).accessibilityLabel(L10n.text("关闭"))
                }
                .withoutSharedGlass()
            }
        }
        .task {
            let owner = model.owner
            do {
                let data = try await model.attachmentData(attachment)
                let read = await Task.detached(priority: .userInitiated) { ScannedDocument.pages(in: data) ?? [] }.value
                guard !Task.isCancelled, owner == model.owner else { return }
                pages = read
                document = PDFDocument(data: data)
                if document == nil { throw ChatError.storage }
            } catch { if !Task.isCancelled { dismiss(); model.show(error) } }
        }
        .onChange(of: model.owner) { _, _ in dismiss() }
        .onChange(of: model.canUseAccount) { _, allowed in if !allowed { dismiss() } }
    }

    private var text: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 24) {
                ForEach(Array(pages.enumerated()), id: \.offset) { index, page in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(L10n.text("第 \(index + 1) 页")).font(.caption.weight(.medium)).foregroundStyle(CoveyColor.stone)
                            .accessibilityAddTraits(.isHeader)
                        if page.isEmpty { Text(L10n.text("这一页没有识别到文字")).foregroundStyle(CoveyColor.stone) }
                        else {
                            if page.unclear { Label(L10n.text("这一页不够清晰，文字可能有误"), systemImage: "exclamationmark.circle").font(.footnote).foregroundStyle(CoveyColor.stone) }
                            Text(page.text).foregroundStyle(CoveyColor.ink).textSelection(.enabled)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                Text(L10n.text("文字在本机识别。模型不支持图片或页数较多时，会发送这些文字。"))
                    .font(.footnote).foregroundStyle(CoveyColor.stone)
            }
            .frame(maxWidth: 680).padding(.horizontal, 20).padding(.vertical, 12)
            .frame(maxWidth: .infinity)
        }
    }
}

private struct ScanPages: UIViewRepresentable {
    let document: PDFDocument

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.displayDirection = .vertical
        view.pageShadowsEnabled = false
        view.backgroundColor = .clear
        view.document = document
        return view
    }
    func updateUIView(_ view: PDFView, context: Context) { if view.document !== document { view.document = document } }
}
