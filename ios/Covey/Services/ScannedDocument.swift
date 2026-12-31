import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers
import Vision

/// What the chat needs to know about a scan without opening its file.
struct ScanInfo: Codable, Equatable, Sendable {
    var pages: Int
    /// Size of the text recognized on this device, as it would be sent. 0 when no page could be read.
    var textBytes: Int
    /// Pages without any recognized text, counted from 1.
    var unread: [Int]
    var hasText: Bool { textBytes > 0 }
}

struct ScanProgress: Equatable, Sendable {
    var page: Int
    var count: Int
}

/// A scan is one PDF: a picture of every page, with the text recognized on this device inside the same file.
/// It does not depend on the model. Which of the two is sent is decided for every request, so a scan stays
/// usable when another model takes over the conversation. No temporary files are written while it is made.
enum ScannedDocument {
    static let maximumPages = 50
    /// Below this a page of small print can no longer be read.
    private static let minimumPageBytes = 60_000
    private static let usualPageBytes = 450_000

    struct Page: Codable, Equatable, Sendable {
        var text: String
        /// Recognition was mostly guessing: blurred, dark or handwritten.
        var unclear: Bool
        var isEmpty: Bool { text.isEmpty }
    }

    // MARK: Making

    /// Takes one page at a time, so a long scan needs no more memory than a short one.
    /// `ready` waits until the app is in front again: recognition is refused in the background.
    static func make(count: Int, room: Int, language: String?, page image: @Sendable (Int) -> CGImage?,
                     ready: @Sendable () async throws -> Void, progress: @Sendable (Int) async -> Void) async throws -> (data: Data, info: ScanInfo) {
        guard count > 0 else { throw ChatError.storage }
        let budget = min(usualPageBytes, room / count)
        guard budget >= minimumPageBytes else {
            throw ChatError.invalidResponse(L10n.text("此次对话需发送的附件总量超过 \(MediaInputPolicy.maximumMegabytes) MB，请减少附件或新建对话。"))
        }
        let output = NSMutableData()
        guard let consumer = CGDataConsumer(data: output), let context = CGContext(consumer: consumer, mediaBox: nil, nil) else { throw ChatError.storage }
        var pages: [Page] = []
        for index in 0..<count {
            try await ready()
            try Task.checkCancellation()
            await progress(index + 1)
            guard let source = autoreleasepool(invoking: { image(index) }) else { throw ChatError.storage }
            var read: Page?
            for attempt in 0..<2 where read == nil {
                if attempt > 0 { try await ready() }
                read = autoreleasepool { try? recognize(source, language: language) }
            }
            try Task.checkCancellation()
            let drawn = autoreleasepool { () -> Bool in
                guard let jpeg = compress(source, budget: budget), let provider = CGDataProvider(data: jpeg as CFData),
                      let picture = CGImage(jpegDataProviderSource: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent) else { return false }
                var box = CGRect(x: 0, y: 0, width: picture.width, height: picture.height)
                context.beginPage(mediaBox: &box)
                context.draw(picture, in: box)
                context.endPage()
                return true
            }
            guard drawn else { throw ChatError.storage }
            pages.append(read ?? Page(text: "", unclear: false))
        }
        context.addDocumentMetadata(try metadata(pages) as CFData)
        context.closePDF()
        let data = output as Data
        return (data, info(pages))
    }

    static func info(_ pages: [Page]) -> ScanInfo {
        let unread = pages.indices.filter { pages[$0].isEmpty }.map { $0 + 1 }
        return ScanInfo(pages: pages.count, textBytes: unread.count == pages.count ? 0 : text(pages).utf8.count, unread: unread)
    }

    private static func compress(_ image: CGImage, budget: Int) -> Data? {
        var smallest: Data?
        for (side, quality) in [(2_048, 0.75), (2_048, 0.55), (1_700, 0.5), (1_400, 0.4)] {
            guard let data = jpeg(image, side: side, quality: quality) else { continue }
            smallest = data
            if data.count <= budget { break }
        }
        return smallest
    }

    private static func jpeg(_ image: CGImage, side: Int, quality: Double) -> Data? {
        let encoded = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(encoded, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality,
                                                        kCGImageDestinationImageMaxPixelSize: side] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? encoded as Data : nil
    }

    // MARK: Recognizing

    private static func recognize(_ image: CGImage, language: String?) throws -> Page {
        let handler = VNImageRequestHandler(cgImage: image)
        let read = try fragments(handler, language: language, detects: false)
        guard read.confidence < unclearBelow else { return Page(text: layOut(read.fragments), unclear: false) }
        // Perhaps the page is in another language. Detecting it is only the second try: it reads clear Chinese and
        // English pages worse, for example it turns "¥" into a dot.
        let detected = try? fragments(handler, language: language, detects: true)
        let best = detected.flatMap { $0.confidence > read.confidence ? $0 : nil } ?? read
        return Page(text: layOut(best.fragments), unclear: !best.fragments.isEmpty && best.confidence < unclearBelow)
    }

    private static let unclearBelow: Float = 0.45

    private static func fragments(_ handler: VNImageRequestHandler, language: String?, detects: Bool) throws -> (fragments: [Fragment], confidence: Float) {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        request.automaticallyDetectsLanguage = detects
        var languages = ["zh-Hans", "zh-Hant", "en-US"]
        // Someone who uses the app in Japanese or Russian scans such pages too. Only the first language decides the script.
        if let language, !["zh", "en"].contains(language),
           let known = try? request.supportedRecognitionLanguages().first(where: { $0 == language || $0.hasPrefix(language + "-") }) {
            languages.insert(known, at: 0)
        }
        request.recognitionLanguages = languages
        try handler.perform([request])
        var fragments: [Fragment] = [], confidence: Float = 0
        for observation in request.results ?? [] {
            guard let best = observation.topCandidates(1).first else { continue }
            let text = best.string.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { continue }
            fragments.append(Fragment(text: text, box: observation.boundingBox))
            confidence += best.confidence
        }
        return (fragments, fragments.isEmpty ? 0 : confidence / Float(fragments.count))
    }

    struct Fragment {
        var text: String
        /// Normalized, with the origin at the bottom left.
        var box: CGRect
    }

    /// Recognition reads a receipt column by column, which parts every item from its price. Fragments beside each
    /// other are put back on one line when the right-hand ones are short, as in receipts, forms and tables.
    /// Two columns of running text stay in the order they were read.
    static func layOut(_ fragments: [Fragment]) -> String {
        var rows: [[Fragment]] = []
        for fragment in fragments.sorted(by: { $0.box.midY > $1.box.midY }) {
            if let first = rows.last?.first, abs(first.box.midY - fragment.box.midY) < min(first.box.height, fragment.box.height) * 0.5 {
                rows[rows.count - 1].append(fragment)
            } else { rows.append([fragment]) }
        }
        rows = rows.map { $0.sorted { $0.box.minX < $1.box.minX } }
        let beside = rows.flatMap { $0.dropFirst().map(\.text.count) }.sorted()
        guard !beside.isEmpty, beside[beside.count / 2] <= 10 else { return fragments.map(\.text).joined(separator: "\n") }
        return rows.map { $0.map(\.text).joined(separator: " | ") }.joined(separator: "\n")
    }

    // MARK: Reading back

    /// The text of every page, or nil when the file is not one of these scans.
    static func pages(in data: Data) -> [Page]? {
        guard let provider = CGDataProvider(data: data as CFData), let document = CGPDFDocument(provider), let catalog = document.catalog else { return nil }
        var stream: CGPDFStreamRef?
        guard CGPDFDictionaryGetStream(catalog, "Metadata", &stream), let stream else { return nil }
        var format = CGPDFDataFormat.raw
        guard let bytes = CGPDFStreamCopyData(stream, &format) as Data? else { return nil }
        let xml = String(decoding: bytes, as: UTF8.self)
        guard let start = xml.range(of: "<covey:pages>"), let end = xml.range(of: "</covey:pages>", range: start.upperBound..<xml.endIndex),
              let packed = Data(base64Encoded: String(xml[start.upperBound..<end.lowerBound])),
              let pages = try? JSONDecoder().decode([Page].self, from: packed), pages.count == document.numberOfPages else { return nil }
        return pages
    }

    private static func metadata(_ pages: [Page]) throws -> Data {
        let packed = try JSONEncoder().encode(pages).base64EncodedString()
        return Data("""
        <?xpacket begin="\u{FEFF}" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:covey="https://cogniticteam.com/ns/scan/1.0/"><covey:pages>\(packed)</covey:pages></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="r"?>
        """.utf8)
    }

    /// One page as a JPEG. `side` limits the longer side in pixels.
    static func picture(_ number: Int, in data: Data, side: CGFloat = 2_048) -> Data? {
        draw(number, in: data, side: side).flatMap { jpeg($0, side: Int(side), quality: 0.75) }
    }

    static func draw(_ number: Int, in data: Data, side: CGFloat) -> CGImage? {
        guard let provider = CGDataProvider(data: data as CFData), let page = CGPDFDocument(provider)?.page(at: number) else { return nil }
        let box = page.getBoxRect(.mediaBox), scale = min(1, side / max(box.width, box.height, 1))
        let width = Int(box.width * scale), height = Int(box.height * scale)
        guard width > 0, height > 0, let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                                             space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        context.interpolationQuality = .high
        context.scaleBy(x: scale, y: scale)
        context.translateBy(x: -box.minX, y: -box.minY)
        context.drawPDFPage(page)
        return context.makeImage()
    }

    // MARK: Sending

    /// The text a model receives. `pictured` are the pages it also gets as pictures.
    static func text(_ pages: [Page], pictured: [Int] = []) -> String {
        let body = pages.enumerated().map { index, page in
            let missing = pictured.contains(index + 1) ? "（这一页没有识别到文字，已附上图片）" : "（这一页没有识别到文字）"
            return "--- 第 \(index + 1) 页 ---\n" + (page.isEmpty ? missing : page.text)
        }.joined(separator: "\n\n")
        return "（以下是扫描件中识别出的文字，可能有个别识别错误）\n" + LocalDocumentText.capped(body).text
    }

    /// Which pages of each scan go out as pictures. A model that sees pictures gets all pages of a scan that fits
    /// the plan's number of attachments per message; of a longer one it gets the text, and pictures only of pages
    /// without text. Everything else is sent as text. The newest messages come first when there is not enough room.
    static func pictured(_ messages: [ChatMessage], capabilities: MediaCapabilities) -> [UUID: [Int]] {
        guard capabilities.images else { return [:] }
        let all = messages.flatMap { $0.attachments ?? [] }
        // The service takes 20 pictures per request; one place is kept for a generated picture of the conversation.
        var places = 19 - all.filter { $0.kind == .image }.count
        var bytes = MediaInputPolicy.maximumBytes - all.reduce(0) { $0 + ($1.scan?.textBytes ?? $1.byteCount) }
        var result: [UUID: [Int]] = [:]
        for message in messages.reversed() {
            let attachments = message.attachments ?? []
            var own = MediaInputPolicy.maximumCount - attachments.filter { $0.scan == nil }.count
            for item in attachments {
                guard let scan = item.scan, scan.pages > 0 else { continue }
                let average = max(1, item.byteCount / scan.pages), room = max(0, min(places, own, bytes / average))
                let chosen = scan.pages <= room ? Array(1...scan.pages) : Array(scan.unread.prefix(room))
                guard !chosen.isEmpty else { continue }
                result[item.id] = chosen
                places -= chosen.count; own -= chosen.count; bytes -= chosen.count * average
            }
        }
        return result
    }

    static func wire(_ attachment: ChatAttachment, data: Data, pictured: [Int]) throws -> [WireAttachment] {
        guard let pages = pages(in: data) else { throw ChatError.invalidResponse(L10n.text("附件已丢失或改变，请重新添加。")) }
        let pictures = try pictured.map { number in
            guard let jpeg = picture(number, in: data) else { throw ChatError.invalidResponse(L10n.text("附件已丢失或改变，请重新添加。")) }
            return WireAttachment(kind: .image, mimeType: "image/jpeg", name: "scan-\(number).jpg", data: jpeg)
        }
        if pictured.count == pages.count { return pictures }
        return [WireAttachment(kind: .file, mimeType: "text/plain", name: attachment.name, data: Data(text(pages, pictured: pictured).utf8))] + pictures
    }
}
