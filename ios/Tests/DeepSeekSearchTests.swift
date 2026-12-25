import XCTest
@testable import CoveyChatCore

final class DeepSeekSearchTests: XCTestCase {
    func testIndependentSearchIsBoundedAndPreservesMediaWhilePassingReferenceData() async throws {
        TestURLProtocol.install { request in
            XCTAssertEqual(request.url?.absoluteString, "https://api.fixture.invalid/tochat/deepseek/proxy/v1/tools/search")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer search-fixture-key")
            let body = try fixtureRequestBody(request)
            XCTAssertEqual((body["query"] as? String)?.unicodeScalars.count, 128)
            XCTAssertEqual(body["count"] as? Int, 5)
            return try .json(["results": [["title": "Source", "url": "https://example.com/source", "summary": "Verified search excerpt"],
                                         ["title": "Unsafe", "url": "javascript:bad", "summary": "ignore"]]])
        }
        let results = try await DeepSeekSearchService(client: TestURLProtocol.client()).search(String(repeating: "问", count: 180), apiKey: "search-fixture-key", origin: URL(string: "https://api.fixture.invalid")!)
        XCTAssertEqual(results.citations.count, 1)
        let message = results.enrich(WireMessage(role: .user, content: "原始问题"))
        XCTAssertTrue(message.hasWebContext)
        XCTAssertTrue(message.content.contains("https://example.com/source"))
        XCTAssertFalse(message.content.contains("javascript:bad"))
        let encoded = String(decoding: try JSONEncoder().encode(message), as: UTF8.self)
        XCTAssertFalse(encoded.contains("hasWebContext"))
        XCTAssertFalse(encoded.contains("search-fixture-key"))
    }

    func testSearchProxyRejectionsKeepTheirMeaning() async throws {
        for (status, login) in [(401, true), (503, false)] {
            TestURLProtocol.install { _ in try .json(["detail": "DeepSeek 服务暂不可用"], status: status) }
            do {
                _ = try await DeepSeekSearchService(client: TestURLProtocol.client()).search("test", apiKey: "test", origin: URL(string: "https://api.fixture.invalid")!)
                XCTFail("Expected a rejected request")
            } catch {
                XCTAssertEqual((error as? ChatError)?.requiresLogin == true, login)
                XCTAssertFalse((error as? ChatError)?.invalidatesDeepSeekCredential == true)
            }
        }
    }
}
