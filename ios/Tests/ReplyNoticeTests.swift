import XCTest
@testable import CoveyChatCore

final class ReplyNoticeTests: XCTestCase {
    override func setUp() { L10n.use(.simplifiedChinese) }
    override func tearDown() { L10n.use(.system); super.tearDown() }

    func testOpeningIsPlainTextFromTheStartOfTheAnswer() {
        XCTAssertEqual(ReplyNotice.opening(of: "好的！\n\n## 建议\n**周六**上午逛植物园，下午去[河边步道](https://example.com/a(1))骑车。周日适合在家休息。\n\n```txt\n不该出现\n```"),
                       "周六上午逛植物园，下午去河边步道骑车。周日适合在家休息。")
        XCTAssertEqual(ReplyNotice.opening(of: "可以。你需要先退出应用。"), "可以。你需要先退出应用。", "“可以”是答案，不是客套话")
        XCTAssertEqual(ReplyNotice.opening(of: "Sure! The build passes now on version 1.1.8 of the app. All tests are green. Extra."),
                       "The build passes now on version 1.1.8 of the app. All tests are green.")
    }

    func testMarkdownForms() {
        XCTAssertEqual(ReplyNotice.plainText("共 2 处：\n- [x] 圆角\n- ~~阴影~~\n![图](a.png)"), "共 2 处：圆角；阴影")
        XCTAssertEqual(ReplyNotice.plainText("Fixed:\n1. *Header*\n2. __Footer__"), "Fixed: Header; Footer")
        XCTAssertEqual(ReplyNotice.plainText("打开 https://example.com/path?q=1 查看"), "打开 example.com 查看")
        XCTAssertEqual(ReplyNotice.plainText("# 只有标题"), "只有标题")
        XCTAssertEqual(ReplyNotice.plainText("| 城市 | 气温 |\n|---|---|\n| 上海 | 12℃ |"), "城市 · 气温；上海 · 12℃")
        XCTAssertEqual(ReplyNotice.plainText("2 * 3 = 6，a*b*c，snake_case_name，List<T>"), "2 * 3 = 6，a*b*c，snake_case_name，List<T>")
        XCTAssertEqual(ReplyNotice.plainText("<think>想一想</think>答案是 <b>4</b>\u{202E}"), "答案是 4")
    }

    func testNothingToShow() {
        for text in ["", "  \n", "```swift\nlet a = 1\n```", "```\n没有闭合", "![图](a.png)"] {
            XCTAssertNil(ReplyNotice.opening(of: text), text)
        }
    }

    func testLongTextIsCutWithoutSplittingCharacters() {
        XCTAssertEqual(ReplyNotice.truncate(String(repeating: "很", count: 200), width: 20), String(repeating: "很", count: 9) + "…")
        XCTAssertEqual(ReplyNotice.truncate("The quick brown fox jumps over the lazy dog", width: 30), "The quick brown fox jumps…")
        XCTAssertEqual(ReplyNotice.truncate("刚好", width: 4), "刚好")
        XCTAssertEqual(ReplyNotice.truncate("第一句，第二句", width: 9), "第一句…")
        for unit in ["👨‍👩‍👧‍👦", "🇨🇳", "e\u{301}", "👍🏽"] {
            let cut = ReplyNotice.truncate(String(repeating: unit, count: 50), width: 21)
            XCTAssertTrue(cut.hasSuffix("…"))
            XCTAssertTrue(cut.dropLast().allSatisfy { $0 == Character(unit) }, unit)
        }
        for text in [String(repeating: "字", count: 900), String(repeating: "word ", count: 300), String(repeating: "x", count: 900)] {
            XCTAssertLessThanOrEqual(ReplyNotice.displayWidth(ReplyNotice.opening(of: text) ?? ""), ReplyNotice.bodyWidth)
        }
    }

    func testKeysAreMasked() throws {
        let opening = try XCTUnwrap(ReplyNotice.opening(of: "密钥是 sk-proj-abcdefghijklmnop1234，密码：hunter2222。"))
        XCTAssertFalse(opening.contains("abcdefgh")); XCTAssertFalse(opening.contains("hunter"))
        XCTAssertTrue(opening.contains("••••••"))
    }

    func testNotificationIsSentOnlyForAReplyThatEndedInTheBackground() {
        func notice(_ outcome: GenerationOutcome, background: Bool = true, text: String = "**好了**，共 3 项。") -> ReplyNotice.Notification? {
            ReplyNotice.notification(outcome: outcome, inBackground: background, title: "周报", text: text)
        }
        XCTAssertEqual(notice(.complete), .init(title: "周报", body: "好了，共 3 项。"))
        XCTAssertEqual(notice(.complete, text: "```\n1\n```"), .init(title: "周报", body: "回答已完成"))
        XCTAssertEqual(notice(.failed), .init(title: "周报", body: "回答未完成，请重试。"))
        XCTAssertNil(notice(.stopped), "用户自己停止的不提醒")
        for outcome in [GenerationOutcome.complete, .failed, .stopped] {
            XCTAssertNil(notice(outcome, background: false), "在前台时不提醒")
        }
    }

    func testNotificationTextIsTranslatedInEveryLanguage() throws {
        let resources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path: "Covey/Resources")
        for language in AppLanguage.allCases where language != .system {
            let bundle = try XCTUnwrap(Bundle(url: resources.appending(path: language.resourceCode + ".lproj")))
            for key in ["回答已完成", "回答未完成，请重试。", "新对话"] {
                let value = bundle.localizedString(forKey: key, value: "missing", table: "Localizable")
                XCTAssertNotEqual(value, "missing", "\(key) in \(language.resourceCode)")
                if language == .englishUS || language == .englishUK { XCTAssertNotEqual(value, key) }
            }
        }
    }

    func testNotificationOpensItsConversationAndIsReplacedPerConversation() {
        let first = UUID(), second = UUID()
        XCTAssertEqual(AppLink.conversation(URL(string: "cognitic-tora://conversation/" + first.uuidString)!), first)
        XCTAssertEqual(ReplyNotice.identifier(for: first), ReplyNotice.identifier(for: first))
        XCTAssertNotEqual(ReplyNotice.identifier(for: first), ReplyNotice.identifier(for: second))
    }

    func testTitle() {
        XCTAssertEqual(ReplyNotice.title("周末行程安排"), "周末行程安排")
        XCTAssertEqual(ReplyNotice.title("  "), "新对话")
        XCTAssertTrue(ReplyNotice.title(String(repeating: "很长的标题", count: 20)).hasSuffix("…"))
    }
}
