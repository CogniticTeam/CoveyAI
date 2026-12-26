import XCTest
@testable import CoveyChatCore

final class ImageSearchTests: XCTestCase {
    private let origin = URL(string: "https://api.fixture.invalid")!

    func testOnlyPlainRequestsForPicturesSearch() {
        for (text, query) in [("帮我找几张柯基的照片", "柯基的照片"), ("幫我搜尋幾張富士山的圖片", "富士山的圖片"), ("给我看几张极光的照片", "极光的照片"),
                              ("搜图：赛博朋克城市", "赛博朋克城市"), ("find me some pictures of red pandas", "red pandas")] {
            let request = ImageSearchRequest(text, attached: false)
            XCTAssertEqual(request?.kind, .text, text); XCTAssertEqual(request?.query, query, text)
        }
        for text in ["画一张柯基的图片", "帮我做一张海报", "找几张图片", "不要搜索，找几张猫的图片", "帮我找一下这段代码的问题", "怎么在 Swift 里搜索图片", "以图搜图", "generate pictures of cats"] {
            XCTAssertNil(ImageSearchRequest(text, attached: false), text)
        }
        XCTAssertEqual(ImageSearchRequest("搜一下外滩夜景图片，再联网查历史", attached: false)?.rest, "再联网查历史")
    }

    func testAnAttachedPictureIsOnlySearchedWhenAsked() {
        for text in ["以图搜图", "帮我找同款", "这张照片的出处是哪里", "幫我搜一下這張圖", "find similar images"] {
            XCTAssertEqual(ImageSearchRequest(text, attached: true)?.kind, .image, text)
        }
        for text in ["帮我看看这张图片", "这张图里是什么花", "找出图片中的错误", "把原图变亮一点", "find bugs in this image"] {
            XCTAssertNil(ImageSearchRequest(text, attached: true), text)
        }
    }

    func testResultsKeepOnlyUsableLinks() async throws {
        TestURLProtocol.install { request in
            XCTAssertEqual(request.url?.absoluteString, "https://api.fixture.invalid/tochat/deepseek/proxy/v1/tools/search")
            let body = try fixtureRequestBody(request)
            XCTAssertEqual(body["type"] as? String, "text_to_image"); XCTAssertEqual(body["query"] as? String, "柯基"); XCTAssertNil(body["image"])
            func row(_ url: Any, _ thumbnail: Any) -> [String: Any] { ["title": "A", "url": "https://example.com/a", "site_name": NSNull(), "image": ["url": url, "thumbnail_url": thumbnail]] }
            return try .json(["results": [row("https://i.fixture.invalid/1", NSNull()), row(NSNull(), NSNull()), row("http://plain.invalid/2", "http://plain.invalid/2"), row("https://i.fixture.invalid/1", NSNull())]])
        }
        let request = try XCTUnwrap(ImageSearchRequest("搜图：柯基", attached: false))
        let result = try await ImageSearchService(client: TestURLProtocol.client()).search(request, picture: nil, token: "fixture", origin: origin)
        XCTAssertEqual(result.phase, .complete); XCTAssertEqual(result.images.map(\.id), ["https://i.fixture.invalid/1"])
        XCTAssertTrue(result.isExpired(at: Date().addingTimeInterval(8 * 86_400)))
        XCTAssertEqual(try JSONDecoder().decode(ReplyImageSearch.self, from: JSONEncoder().encode(result)), result)
    }

    func testRefusalsBecomePartOfTheResult() async throws {
        let request = try XCTUnwrap(ImageSearchRequest("搜图：柯基", attached: false))
        for (status, body, reason) in [(400, ["error": ["message": "Content Exists Risk"]], ReplyImageSearch.Failure.blocked), (413, ["error": ["message": ""]], .tooLarge),
                                       (429, ["error": ["message": ""]], .busy), (502, ["error": ["message": ""]], .unavailable)] {
            TestURLProtocol.install { _ in try .json(body, status: status) }
            let result = try await ImageSearchService(client: TestURLProtocol.client()).search(request, picture: nil, token: "fixture", origin: origin)
            XCTAssertEqual(result.phase, .failed); XCTAssertEqual(result.failure, reason)
        }
    }
}
