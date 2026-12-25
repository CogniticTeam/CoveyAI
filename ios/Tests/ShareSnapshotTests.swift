import Foundation
import XCTest
@testable import CoveyChatCore

final class ShareSnapshotTests: XCTestCase {
    func testOnlyFinishedTextIsSharedAndKeysAreMasked() {
        var reply = ChatMessage(role: .assistant, text: "去植物园。")
        reply.reasoning = "内部思考"
        var streaming = ChatMessage(role: .assistant, text: "还在写")
        streaming.status = .streaming
        let messages = ShareSnapshot.messages(from: [
            ChatMessage(role: .user, text: "规划周末，我的 key 是 sk-proj-abcdefghijklmnopqrstuv，密码是 hunter2abc"),
            ChatMessage(role: .tool, text: "tool output"),
            reply,
            ChatMessage(role: .assistant, text: "   "),
            streaming,
        ])
        XCTAssertEqual(messages.map(\.role), ["user", "assistant"])
        XCTAssertEqual(messages[1].text, "去植物园。")
        XCTAssertFalse(messages[0].text.contains("sk-proj"))
        XCTAssertFalse(messages[0].text.contains("hunter2abc"))
        XCTAssertTrue(messages[0].text.contains("密码是 ••••••"), messages[0].text)
    }

    func testDecodesServerRecords() throws {
        let json = #"{"shares":[{"id":"AbCdEfGhIjKlMnOpQrStUv","url":"https://api.cogniticteam.com/s/AbCdEfGhIjKlMnOpQrStUv","title":"周末","message_count":2,"views":3,"created_at":1765600000000}]}"#
        let list = try JSONDecoder().decode(ShareLinkService.List.self, from: Data(json.utf8))
        XCTAssertEqual(list.shares.first?.views, 3)
        XCTAssertEqual(list.shares.first?.createdAt.timeIntervalSince1970, 1_765_600_000)
    }
}
