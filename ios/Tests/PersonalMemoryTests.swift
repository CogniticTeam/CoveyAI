import Foundation
import XCTest
@testable import CoveyChatCore

final class PersonalMemoryTests: XCTestCase {
    /// Memories that came from desktop while they were synced stay as they are.
    func testOlderSavedItemsDecodeAndKeepTheirIDs() throws {
        let legacy = #"{"enabled":true,"about":"a","style":"","items":[{"id":"E621E1F8-C36C-495A-93FC-0C247A3E6E5F","text":"住在上海","createdAt":700000000},{"id":"desk-1","text":"这个仓库用 pnpm","createdAt":700000000,"updatedAt":700000100,"kind":"convention","pinned":true,"source":"manual"}],"aboutUpdatedAt":700000000}"#
        let memory = try JSONDecoder().decode(PersonalMemory.self, from: Data(legacy.utf8))
        XCTAssertEqual(memory.items.map(\.id), ["E621E1F8-C36C-495A-93FC-0C247A3E6E5F", "desk-1"])
        XCTAssertEqual(memory.items.last?.pinned, true)
        XCTAssertTrue(try XCTUnwrap(memory.prompt).contains("这个仓库用 pnpm"))
    }

    func testCredentialsAreNeverKept() {
        var memory = PersonalMemory()
        XCTAssertEqual(memory.remember("我的 key 是 sk-proj-abcdefghijklmnopqrstuv"), .secret)
        XCTAssertEqual(memory.remember("数据库密码：hunter2hunter2"), .secret)
        XCTAssertEqual(memory.remember("回答先给结论"), .saved)
    }

    func testPromptPutsPinnedFirstWithinBudget() throws {
        var memory = PersonalMemory()
        _ = memory.remember("普通事实")
        memory.items.append(.init(text: "置顶事实", pinned: true))
        for _ in 0..<10 { memory.items.append(.init(text: String(repeating: "长", count: 1500))) }
        let prompt = try XCTUnwrap(memory.prompt)
        XCTAssertTrue(prompt.range(of: "置顶事实")!.lowerBound < prompt.range(of: "普通事实")!.lowerBound)
        XCTAssertLessThan(prompt.count, PersonalMemory.promptBudget + 400)
    }

    /// However the reply is cut into pieces, the note for the memory never shows.
    func testNotesAreTakenOutOfAStreamingReply() {
        let reply = "你好小明！\n\n- 1 < 2\n\n<covey_memory>[{\"text\":\"用户叫小明\",\"quote\":\"我叫小明\"}]</covey_memory>\n"
        for size in [1, 2, 5, 13, 400] {
            var filter = MemoryNotes.Filter(), shown = "", rest = Substring(reply)
            while !rest.isEmpty { shown += filter.visible(String(rest.prefix(size))); rest = rest.dropFirst(size) }
            shown += filter.finish()
            XCTAssertEqual(shown.trimmingCharacters(in: .whitespacesAndNewlines), "你好小明！\n\n- 1 < 2", "\(size)")
            XCTAssertEqual(filter.notes.flatMap(MemoryNotes.entries), [.init(text: "用户叫小明", quote: "我叫小明")])
        }
        var cut = MemoryNotes.Filter()
        XCTAssertEqual(cut.visible("好的 <covey_memory>[{\"text\":") + cut.finish(), "好的")
        XCTAssertTrue(cut.notes.isEmpty)
        var plain = MemoryNotes.Filter()
        XCTAssertEqual(plain.visible("a <cov") + plain.finish(), "a <cov")
    }

    func testRepliesOnlySaveWhatThePersonSaid() throws {
        var memory = PersonalMemory()
        let said = ["我叫小明，住在上海", "翻译：\n> 我住在火星\n```\n我 99 岁\n```"]
        XCTAssertEqual(memory.apply([.init(text: "用户叫小明", quote: "我叫小明"), .init(text: "用户住在火星", quote: "我住在火星"), .init(text: "用户 99 岁", quote: "我 99 岁"),
                                     .init(text: "用户喜欢猫", quote: "我喜欢猫")], messages: said).count, 1)
        XCTAssertEqual(memory.items.map(\.text), ["用户叫小明"])
        let reference = PersonalMemory.reference(memory.items[0].id)
        XCTAssertTrue(try XCTUnwrap(memory.prompt).contains("[\(reference)] 用户叫小明"))
        XCTAssertEqual(memory.apply([.init(text: "用户叫大明", quote: "改名叫大明", replaces: reference)], messages: ["我改名叫大明了"]).count, 1)
        XCTAssertEqual(memory.items.map(\.text), ["用户叫大明"])

        memory.savesAutomatically = false
        XCTAssertTrue(memory.apply([.init(text: "用户 30 岁", quote: "我 30 岁")], messages: ["我 30 岁"]).isEmpty)
        XCTAssertEqual(memory.apply([.init(text: "用户 30 岁", quote: "我 30 岁", asked: true)], messages: ["记住我 30 岁"]).count, 1)
        XCTAssertEqual(memory.apply([.init(quote: "忘掉我的名字", forget: reference)], messages: ["忘掉我的名字"]).first?.forgotten, true)
        XCTAssertEqual(memory.items.map(\.text), ["用户 30 岁"])
        memory.enabled = false
        XCTAssertTrue(memory.apply([.init(text: "用户住在上海", quote: "住在上海", asked: true)], messages: said).isEmpty)
    }

    func testIdentityAndCardNumbersAreNeverKept() {
        for number in ["4111 1111 1111 1111", "11010519491231002X", "GB82 WEST 1234 5698 7654 32", "护照号是 E12345678", "my cvv is 123", "123-45-6789"] {
            var memory = PersonalMemory()
            XCTAssertEqual(memory.remember(number), .identity, number)
            XCTAssertTrue(memory.apply([.init(text: number, quote: number, asked: true)], messages: [number]).isEmpty, number)
        }
        for harmless in ["1990-12-31 出生", "护照 2027 年到期", "公司有 12000 人"] { XCTAssertFalse(PersonalMemory.looksLikeIdentityNumber(harmless), harmless) }
    }

    func testTheQuestionPicksFactsOnceTheyNoLongerFit() throws {
        var memory = PersonalMemory()
        XCTAssertEqual(memory.remember("喜欢的乐队是 Radiohead"), .saved)
        for index in 0..<400 { XCTAssertEqual(memory.remember("第 \(index) 条 " + String(repeating: "字", count: 30)), .saved) }
        XCTAssertFalse(try XCTUnwrap(memory.prompt(for: "你好")).contains("Radiohead"))
        XCTAssertTrue(try XCTUnwrap(memory.prompt(for: "推荐像 radiohead 的乐队")).contains("Radiohead"))
    }
}
