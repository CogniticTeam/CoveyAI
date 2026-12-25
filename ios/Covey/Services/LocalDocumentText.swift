import Compression
import CoreGraphics
import Foundation
import PDFKit
import Vision

/// Reads attachments on this device so a model without file or image input can still answer about
/// them: xlsx sheets and docx text are parsed here, scanned PDF pages and images go through Vision OCR.
/// Matches Covey for desktop (`packages/core/src/attachments.js`).
enum LocalDocumentText {
    static let maximumCharacters = 80_000
    static let maximumSheetRows = 2_000
    static let maximumSheetColumns = 60
    static let maximumOCRPages = 20
    static let officeExtensions: Set<String> = ["xlsx", "docx"]

    enum Failure: Error, Equatable { case unreadable, empty, noText }

    // MARK: Zip

    /// Entry name → contents, for stored and deflated entries (what Office writes).
    static func unzip(_ data: Data) throws -> [String: Data] {
        let bytes = [UInt8](data)
        func u16(_ at: Int) -> Int { at + 2 <= bytes.count ? Int(bytes[at]) | Int(bytes[at + 1]) << 8 : 0 }
        func u32(_ at: Int) -> Int { at + 4 <= bytes.count ? u16(at) | u16(at + 2) << 16 : 0 }
        guard bytes.count >= 22 else { throw Failure.unreadable }
        var end = -1
        var index = bytes.count - 22
        while index >= max(0, bytes.count - 65_557) {
            if u32(index) == 0x06054b50 { end = index; break }
            index -= 1
        }
        guard end >= 0 else { throw Failure.unreadable }
        var offset = u32(end + 16)
        var entries: [String: Data] = [:]
        for _ in 0..<u16(end + 10) {
            guard u32(offset) == 0x02014b50 else { throw Failure.unreadable }
            let method = u16(offset + 10), compressed = u32(offset + 20), size = u32(offset + 24)
            let nameLength = u16(offset + 28), extraLength = u16(offset + 30), commentLength = u16(offset + 32)
            let local = u32(offset + 42)
            let name = String(decoding: bytes[(offset + 46)..<min(bytes.count, offset + 46 + nameLength)], as: UTF8.self)
            offset += 46 + nameLength + extraLength + commentLength
            guard name.hasSuffix(".xml") || name.hasSuffix(".rels"), u32(local) == 0x04034b50, size <= 64 * 1024 * 1024 else { continue }
            let start = local + 30 + u16(local + 26) + u16(local + 28)
            guard start + compressed <= bytes.count else { throw Failure.unreadable }
            let body = Data(bytes[start..<(start + compressed)])
            if method == 0 { entries[name] = body; continue }
            guard method == 8 else { continue }
            var output = Data(count: max(size, 1))
            let written = output.withUnsafeMutableBytes { target in
                body.withUnsafeBytes { source in
                    compression_decode_buffer(target.bindMemory(to: UInt8.self).baseAddress!, size,
                                              source.bindMemory(to: UInt8.self).baseAddress!, compressed, nil, COMPRESSION_ZLIB)
                }
            }
            guard written == size else { throw Failure.unreadable }
            entries[name] = output.prefix(written)
        }
        return entries
    }

    // MARK: XML helpers

    static func unescape(_ value: String) -> String {
        guard value.contains("&") else { return value }
        var result = ""
        var rest = Substring(value)
        while let amp = rest.firstIndex(of: "&") {
            result += rest[..<amp]
            guard let semi = rest[amp...].firstIndex(of: ";"), rest.distance(from: amp, to: semi) <= 10 else { result += "&"; rest = rest[rest.index(after: amp)...]; continue }
            let entity = rest[rest.index(after: amp)..<semi]
            switch entity {
            case "amp": result += "&"
            case "lt": result += "<"
            case "gt": result += ">"
            case "quot": result += "\""
            case "apos": result += "'"
            default:
                let hex = entity.hasPrefix("#x") || entity.hasPrefix("#X")
                if entity.hasPrefix("#"), let code = UInt32(entity.dropFirst(hex ? 2 : 1), radix: hex ? 16 : 10), let scalar = Unicode.Scalar(code) {
                    result.unicodeScalars.append(scalar)
                } else { result += "&" + entity + ";" }
            }
            rest = rest[rest.index(after: semi)...]
        }
        return result + rest
    }

    private static func matches(_ pattern: String, in text: String) -> [[String]] {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.dotMatchesLineSeparators]) else { return [] }
        let range = NSRange(text.startIndex..., in: text)
        return regex.matches(in: text, range: range).map { match in
            (0..<match.numberOfRanges).map { index in
                Range(match.range(at: index), in: text).map { String(text[$0]) } ?? ""
            }
        }
    }
    private static func attribute(_ tag: String, _ name: String) -> String? {
        matches("\\s\(name)=\"([^\"]*)\"", in: tag).first?[1]
    }
    private static func runs(_ xml: String) -> String {
        matches("<(?:\\w+:)?t(?:\\s[^>]*)?>(.*?)</(?:\\w+:)?t>", in: xml).map { unescape($0[1]) }.joined()
    }
    private static func text(_ entries: [String: Data], _ name: String) -> String? {
        entries[name].map { String(decoding: $0, as: UTF8.self) }
    }

    // MARK: xlsx

    static func xlsx(_ data: Data) throws -> (text: String, sheets: Int, truncated: Bool) {
        let entries = try unzip(data)
        guard let workbook = text(entries, "xl/workbook.xml") else { throw Failure.unreadable }
        var targets: [String: String] = [:]
        for tag in matches("<Relationship\\b[^>]*>", in: text(entries, "xl/_rels/workbook.xml.rels") ?? "") {
            if let id = attribute(tag[0], "Id"), let target = attribute(tag[0], "Target") { targets[id] = target }
        }
        let shared = matches("<si>(.*?)</si>", in: text(entries, "xl/sharedStrings.xml") ?? "").map { runs($0[1]) }
        var sections: [String] = []
        var truncated = false
        for tag in matches("<sheet\\b[^>]*>", in: workbook) {
            let name = unescape(attribute(tag[0], "name") ?? "Sheet\(sections.count + 1)")
            var target = attribute(tag[0], "r:id").flatMap { targets[$0] } ?? ""
            target = target.hasPrefix("/") ? String(target.dropFirst()) : "xl/" + target.replacingOccurrences(of: "./", with: "")
            guard let xml = text(entries, target) else { continue }
            var rows: [[String]] = []
            var width = 0
            for row in matches("<row\\b[^>]*>(.*?)</row>", in: xml) {
                if rows.count >= maximumSheetRows { truncated = true; break }
                var cells: [String] = []
                for cell in matches("<c\\b([^>]*?)(?:/>|>(.*?)</c>)", in: row[1]) {
                    let column = columnIndex(attribute(" " + cell[1], "r") ?? "") ?? cells.count
                    guard column < maximumSheetColumns else { truncated = true; continue }
                    let type = attribute(" " + cell[1], "t")
                    let raw = matches("<v>(.*?)</v>", in: cell[2]).first?[1]
                    var value = ""
                    switch type {
                    case "s": value = raw.flatMap(Int.init).flatMap { $0 < shared.count ? shared[$0] : nil } ?? ""
                    case "inlineStr": value = runs(cell[2])
                    case "b": value = raw == "1" ? "TRUE" : raw == "0" ? "FALSE" : ""
                    default: value = raw.map(unescape) ?? ""
                    }
                    while cells.count <= column { cells.append("") }
                    cells[column] = value.replacingOccurrences(of: "\n", with: " ").replacingOccurrences(of: "|", with: "\\|").trimmingCharacters(in: .whitespaces)
                }
                while cells.last == "" { cells.removeLast() }
                guard !cells.isEmpty else { continue }
                width = max(width, cells.count)
                rows.append(cells)
            }
            guard !rows.isEmpty else { sections.append("## 工作表：\(name)（0 行）\n（空表）"); continue }
            var lines = rows.map { row in "| " + (0..<width).map { $0 < row.count ? row[$0] : "" }.joined(separator: " | ") + " |" }
            lines.insert("|" + String(repeating: " --- |", count: width), at: 1)
            sections.append("## 工作表：\(name)（\(rows.count) 行）\n" + lines.joined(separator: "\n"))
        }
        guard !sections.isEmpty else { throw Failure.empty }
        return (sections.joined(separator: "\n\n"), sections.count, truncated)
    }

    static func columnIndex(_ reference: String) -> Int? {
        let letters = reference.uppercased().prefix { $0.isASCII && $0.isLetter }
        guard !letters.isEmpty else { return nil }
        return letters.reduce(0) { $0 * 26 + Int($1.asciiValue! - 64) } - 1
    }

    // MARK: docx

    static func docx(_ data: Data) throws -> String {
        guard let xml = text(try unzip(data), "word/document.xml") else { throw Failure.unreadable }
        func inline(_ part: String) -> String {
            var value = part.replacingOccurrences(of: "<w:tab/>", with: "\t")
            value = value.replacingOccurrences(of: "<w:(?:br|cr)\\b[^>]*/>", with: "\n", options: .regularExpression)
            value = value.replacingOccurrences(of: "<w:t(?:\\s[^>]*)?>(.*?)</w:t>", with: "\u{1}$1\u{1}", options: .regularExpression)
            value = value.replacingOccurrences(of: "</w:p>", with: "\n")
            value = value.replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
            return unescape(value.replacingOccurrences(of: "\u{1}", with: ""))
        }
        var body = xml
        for table in matches("<w:tbl>.*?</w:tbl>", in: xml) {
            let rows = matches("<w:tr\\b[^>]*>(.*?)</w:tr>", in: table[0]).map { row in
                matches("<w:tc\\b[^>]*>(.*?)</w:tc>", in: row[1]).map {
                    inline($0[1]).components(separatedBy: .newlines).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: " ")
                }.joined(separator: " | ")
            }
            let escaped = rows.joined(separator: "\n").replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
            if let range = body.range(of: table[0]) { body.replaceSubrange(range, with: "<w:p><w:r><w:t>\(escaped)</w:t></w:r></w:p>") }
        }
        let text = inline(body).components(separatedBy: "\n").map { $0.replacingOccurrences(of: "\\s+$", with: "", options: .regularExpression) }
            .joined(separator: "\n").replacingOccurrences(of: "\n{3,}", with: "\n\n", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { throw Failure.empty }
        return text
    }

    // MARK: OCR

    /// Recognized text of an image (Simplified/Traditional Chinese and English), lines in reading order.
    static func recognize(_ image: CGImage) throws -> String {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
        try VNImageRequestHandler(cgImage: image).perform([request])
        return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
    }

    /// PDF text page by page; pages with almost no text (scans) are OCR'd, up to `maximumOCRPages`.
    static func pdf(_ document: PDFDocument, maximumPages: Int = 100) -> (text: String, pages: Int, ocr: Bool, hasText: Bool) {
        var pages: [String] = []
        var recognized = 0
        var hasText = false
        for index in 0..<min(document.pageCount, maximumPages) {
            guard let page = document.page(at: index) else { continue }
            var text = page.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if text.filter({ !$0.isWhitespace }).count < 20, recognized < maximumOCRPages, let image = render(page) {
                recognized += 1
                if let read = try? recognize(image), read.filter({ !$0.isWhitespace }).count > text.filter({ !$0.isWhitespace }).count { text = read }
            }
            if !text.isEmpty { hasText = true }
            pages.append("--- 第 \(index + 1) 页 ---\n" + text)
        }
        return (pages.joined(separator: "\n\n"), document.pageCount, recognized > 0, hasText)
    }

    private static func render(_ page: PDFPage) -> CGImage? {
        let box = page.bounds(for: .mediaBox)
        let scale = min(2.5, 2400 / max(box.width, box.height, 1))
        let width = Int(box.width * scale), height = Int(box.height * scale)
        guard width > 0, height > 0, let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                                             space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        context.scaleBy(x: scale, y: scale)
        context.translateBy(x: -box.minX, y: -box.minY)
        page.draw(with: .mediaBox, to: context)
        return context.makeImage()
    }

    /// Caps one file's text and says so.
    static func capped(_ text: String) -> (text: String, truncated: Bool) {
        text.count > maximumCharacters ? (String(text.prefix(maximumCharacters)) + "\n…（内容过长，后面部分已省略）", true) : (text, false)
    }
}
