import AppKit
import Compression
import CoreText
import Foundation
import PDFKit
import XCTest
@testable import CoveyChatCore

final class LocalDocumentTextTests: XCTestCase {
    private var directory: URL!

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory.appending(path: "LocalDocumentTextTests-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: directory) }

    /// A zip with deflated entries, laid out the way Office writes them.
    private func zip(_ files: [(String, String)]) -> Data {
        var locals = Data(), central = Data()
        func le16(_ value: Int) -> Data { withUnsafeBytes(of: UInt16(value).littleEndian) { Data($0) } }
        func le32(_ value: Int) -> Data { withUnsafeBytes(of: UInt32(value).littleEndian) { Data($0) } }
        for (name, content) in files {
            let raw = Data(content.utf8)
            var packed = Data(count: raw.count + 1024)
            let size = packed.withUnsafeMutableBytes { target in
                raw.withUnsafeBytes { source in
                    compression_encode_buffer(target.bindMemory(to: UInt8.self).baseAddress!, raw.count + 1024,
                                              source.bindMemory(to: UInt8.self).baseAddress!, raw.count, nil, COMPRESSION_ZLIB)
                }
            }
            packed = packed.prefix(size)
            let nameData = Data(name.utf8)
            let offset = locals.count
            let localParts: [Data] = [le32(0x04034b50), le16(20), le16(0), le16(8), le32(0), le32(0), le32(packed.count), le32(raw.count),
                                      le16(nameData.count), le16(0), nameData, packed]
            let centralParts: [Data] = [le32(0x02014b50), le16(20), le16(20), le16(0), le16(8), le32(0), le32(0), le32(packed.count), le32(raw.count),
                                        le16(nameData.count), le16(0), le16(0), le16(0), le16(0), le32(0), le32(offset), nameData]
            localParts.forEach { locals.append($0) }
            centralParts.forEach { central.append($0) }
        }
        var end = Data()
        let endParts: [Data] = [le32(0x06054b50), le16(0), le16(0), le16(files.count), le16(files.count), le32(central.count), le32(locals.count), le16(0)]
        endParts.forEach { end.append($0) }
        var out = locals
        out.append(central)
        out.append(end)
        return out
    }

    private var xlsx: Data {
        zip([
            ("xl/workbook.xml", #"<workbook><sheets><sheet name="销售" sheetId="1" r:id="rId1"/></sheets></workbook>"#),
            ("xl/_rels/workbook.xml.rels", #"<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>"#),
            ("xl/sharedStrings.xml", "<sst><si><t>地区</t></si><si><t>金额</t></si><si><r><t>华</t></r><r><t>东</t></r></si></sst>"),
            ("xl/worksheets/sheet1.xml", #"<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>1200.5</v></c><c r="D2" t="inlineStr"><is><t>备注 &amp; 说明</t></is></c></row></sheetData></worksheet>"#),
        ])
    }

    /// A white image with two lines of black text.
    private func textImage(_ lines: [String]) -> CGImage {
        let context = CGContext(data: nil, width: 1200, height: 320, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        context.setFillColor(.white); context.fill(CGRect(x: 0, y: 0, width: 1200, height: 320))
        for (index, line) in lines.enumerated() {
            let text = NSAttributedString(string: line, attributes: [.font: NSFont.systemFont(ofSize: 56), .foregroundColor: NSColor.black])
            context.textPosition = CGPoint(x: 40, y: 200 - index * 110)
            CTLineDraw(CTLineCreateWithAttributedString(text), context)
        }
        return context.makeImage()!
    }

    func testXlsxBecomesAMarkdownTablePerSheet() throws {
        let read = try LocalDocumentText.xlsx(xlsx)
        XCTAssertEqual(read.sheets, 1)
        XCTAssertTrue(read.text.contains("## 工作表：销售（2 行）"), read.text)
        XCTAssertTrue(read.text.contains("| 华东 | 1200.5 |  | 备注 & 说明 |"), read.text)
        XCTAssertThrowsError(try LocalDocumentText.xlsx(Data("nope".utf8)))
    }

    func testDocxKeepsParagraphsAndTableRows() throws {
        let docx = zip([("word/document.xml", "<w:document><w:body><w:p><w:r><w:t>合同编号：</w:t></w:r><w:r><w:t xml:space=\"preserve\">A-17 &amp; B</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>甲方</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>乙方</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:t>第一行</w:t><w:br/><w:t>第二行</w:t></w:r></w:p></w:body></w:document>")])
        XCTAssertEqual(try LocalDocumentText.docx(docx), "合同编号：A-17 & B\n甲方 | 乙方\n第一行\n第二行")
    }

    func testRecognizesTextInImagesAndScannedPDFs() throws {
        let image = textImage(["季度报告：销售额增长", "Revenue 2026"])
        let text = try LocalDocumentText.recognize(image)
        XCTAssertTrue(text.contains("季度报告"), text)
        XCTAssertTrue(text.contains("Revenue"), text)

        let document = PDFDocument()
        document.insert(PDFPage(image: NSImage(cgImage: image, size: NSSize(width: 600, height: 160)))!, at: 0)
        let read = LocalDocumentText.pdf(document)
        XCTAssertTrue(read.ocr)
        XCTAssertTrue(read.hasText)
        XCTAssertTrue(read.text.hasPrefix("--- 第 1 页 ---\n"), read.text)
        XCTAssertTrue(read.text.contains("季度报告"), read.text)
    }

    func testTextOnlyModelsReceiveFilesAsLabeledText() async throws {
        let store = AttachmentStore(root: directory.appending(path: "uploads"))
        let textOnly = MediaCapabilities(localDocuments: true)
        XCTAssertTrue(textOnly.canUpload)

        let sheetURL = directory.appending(path: "预算.xlsx")
        try xlsx.write(to: sheetURL)
        let sheet = try await store.importFile(sheetURL, owner: "o", capabilities: textOnly)
        XCTAssertEqual(sheet.kind, .file)
        XCTAssertEqual(sheet.mimeType, "text/plain")
        XCTAssertEqual(sheet.name, "预算.xlsx")

        let imageURL = directory.appending(path: "截图.png")
        let destination = CGImageDestinationCreateWithURL(imageURL as CFURL, "public.png" as CFString, 1, nil)!
        CGImageDestinationAddImage(destination, textImage(["发票金额 980 元"]), nil)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        let shot = try await store.importFile(imageURL, owner: "o", capabilities: textOnly)
        XCTAssertEqual(shot.mimeType, "text/plain")
        let shotText = String(decoding: try await store.bytes(shot, owner: "o"), as: UTF8.self)
        XCTAssertTrue(shotText.contains("980"), shotText)

        let legacy = directory.appending(path: "旧表.xls")
        try Data("x".utf8).write(to: legacy)
        do { _ = try await store.importFile(legacy, owner: "o", capabilities: textOnly); XCTFail("xls must be refused") }
        catch { XCTAssertTrue(error.localizedDescription.contains("xlsx"), error.localizedDescription) }

        let message = try WireMessage(role: .user, content: "对比一下", attachments: [
            try await store.wire(sheet, owner: "o"), try await store.wire(shot, owner: "o"),
        ]).expandingTextDocuments()
        XCTAssertTrue(message.attachments.isEmpty)
        XCTAssertTrue(message.content.contains("用户附加了 2 个文件"), message.content)
        XCTAssertTrue(message.content.contains("[文件 1：预算.xlsx]"), message.content)
        XCTAssertTrue(message.content.contains("[文件 2：截图.png]"), message.content)
    }

    func testDefaultCapabilitiesAcceptNoUploads() {
        XCTAssertFalse(MediaCapabilities().canUpload)
        XCTAssertEqual(MediaInputPolicy.maximumCount, 10)
    }
}
