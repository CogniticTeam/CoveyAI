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
}
