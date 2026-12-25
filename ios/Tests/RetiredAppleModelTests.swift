import Foundation
import XCTest
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
@testable import CoveyChatCore

/// The Apple on-device and Private Cloud Compute models are gone. What people saved while they
/// existed (a model choice, conversations, generated pictures) must keep working.
@MainActor
final class RetiredAppleModelTests: XCTestCase {
    private var directories: [URL] = []
    override func tearDownWithError() throws { for url in directories { try FileManager.default.removeItem(at: url) }; directories = [] }

    func testConcurrentBootstrapWaitsForOneVerifiedSession() async throws {
        TestURLProtocol.install { request in
            var response = try XCTUnwrap(fixtureAccountResponse(request))
            if request.url?.path == "/auth/me" { response.delayNanoseconds = 50_000_000 }
            return response
        }
        let directory = try fixtureTemporaryDirectory()
        directories.append(directory)
        let preferences = ChatPreferences(defaults: MemoryDefaults(suiteName: nil)!)
        preferences.serviceURL = fixtureServiceURL.absoluteString
        let credentials = MemoryCredentials()
        let saved = AuthSession(token: fixtureSessionToken, profile: fixtureProfile())
        try credentials.set(String(decoding: JSONEncoder().encode(saved), as: UTF8.self), for: fixtureSessionKey())
        let model = AppModel(preferences: preferences, credentials: credentials, client: TestURLProtocol.client(),
                             databaseURL: directory.appending(path: "cold.sqlite3"), aiConsent: ApprovedAIConsentFixture())
        async let first: Void = model.bootstrap()
        async let second: Void = model.bootstrap()
        _ = await (first, second)
        XCTAssertFalse(model.isBootstrapping)
        XCTAssertTrue(model.canUseAccount)
        XCTAssertEqual(TestURLProtocol.requests.filter { $0.url?.path == "/auth/me" }.count, 1)
    }

    func testModelListNeverOffersAnAppleModel() async throws {
        let (model, _, _) = try await fixture()
        XCTAssertFalse(model.models.isEmpty)
        XCTAssertFalse(model.models.contains { RetiredAppleModel.matches($0.id) || $0.name.contains("Apple") })
        XCTAssertFalse(model.composerModelOptions.contains { RetiredAppleModel.matches($0.id) })
    }

    func testSavedAppleSelectionMovesToTheDefaultModel() async throws {
        for retired in ["apple-local", "apple-cloud"] {
            TestURLProtocol.installAccountResponses()
            let directory = try fixtureTemporaryDirectory()
            directories.append(directory)
            let preferences = ChatPreferences(defaults: MemoryDefaults(suiteName: nil)!)
            preferences.serviceURL = fixtureServiceURL.absoluteString
            let credentials = MemoryCredentials()
            let saved = AuthSession(token: fixtureSessionToken, profile: fixtureProfile())
            try credentials.set(String(decoding: JSONEncoder().encode(saved), as: UTF8.self), for: fixtureSessionKey())
            let first = AppModel(preferences: preferences, credentials: credentials, client: TestURLProtocol.client(),
                                 databaseURL: directory.appending(path: "first.sqlite3"), aiConsent: ApprovedAIConsentFixture())
            await first.bootstrap()
            XCTAssertTrue(first.canUseAccount)
            let owner = first.owner
            preferences.selectModel(retired, owner: owner)

            let model = AppModel(preferences: preferences, credentials: credentials, client: TestURLProtocol.client(),
                                 databaseURL: directory.appending(path: "second.sqlite3"), aiConsent: ApprovedAIConsentFixture())
            await model.bootstrap()
            XCTAssertTrue(model.canUseAccount)
            XCTAssertEqual(model.selectedModel?.model, OfficialChatPolicy.modelID, retired)
            XCTAssertEqual(model.selectedModelID, model.selectedModel?.id, retired)
            XCTAssertEqual(preferences.selectedModel(owner: owner), model.selectedModel?.id, retired)
        }
    }

    func testConversationSavedWithAnAppleModelOpensAndAnswersWithTheDefaultModel() async throws {
        let (model, store, _) = try await fixture()
        var old = Conversation(owner: model.owner, title: "旧的本机对话", modelID: "apple-local")
        old.messages = [ChatMessage(role: .user, text: "你好"), ChatMessage(role: .assistant, text: "旧回答")]
        try await store.save(old)
        await model.openConversation(old.id)
        XCTAssertEqual(model.conversation?.id, old.id)
        XCTAssertEqual(model.conversation?.messages.count, 2)
        XCTAssertEqual(model.selectedModel?.model, OfficialChatPolicy.modelID)
        model.draft = "继续"
        XCTAssertTrue(model.canSend)
    }

    func testOldMessagesDecodeWithoutImageFieldAndRoundTripImageReferences() throws {
        let old = ChatMessage(role: .user, text: "旧消息")
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(old)) as? [String: Any])
        json.removeValue(forKey: "imageID")
        let decoded = try JSONDecoder().decode(ChatMessage.self, from: JSONSerialization.data(withJSONObject: json))
        XCTAssertNil(decoded.imageID)
        let image = ChatMessage(role: .assistant, text: "配图", imageID: UUID())
        XCTAssertEqual(try JSONDecoder().decode(ChatMessage.self, from: JSONEncoder().encode(image)), image)
    }

    func testPictureGeneratedEarlierStaysReadableUntilItsConversationIsDeleted() async throws {
        let (model, store, directory) = try await fixture()
        let images = GeneratedImageStore(root: directory.appending(path: "images"))
        let imageID = try await images.importImage(from: makeImage(in: directory), owner: model.owner)
        var old = Conversation(owner: model.owner, title: "生成配图", modelID: "apple-local")
        old.messages = [ChatMessage(role: .assistant, text: "配图", imageID: imageID)]
        try await store.save(old)
        await model.openConversation(old.id)
        XCTAssertEqual(model.conversationImages.count, 1)
        let data = try await model.generatedImageData(imageID)
        XCTAssertFalse(data.isEmpty)
        await model.deleteConversation(old.id)
        do { _ = try await model.generatedImageData(imageID); XCTFail("Deleted image must not remain readable") }
        catch { }
    }

    func testImageStoreSeparatesOwners() async throws {
        let (_, _, directory) = try await fixture()
        let images = GeneratedImageStore(root: directory.appending(path: "isolated-images"))
        let id = try await images.importImage(from: makeImage(in: directory), owner: "alice")
        do { _ = try await images.data(id: id, owner: "bob"); XCTFail("Image must be scoped to its owner") }
        catch { }
    }

    private func makeImage(in directory: URL, gray: CGFloat = 1) throws -> URL {
        let context = try XCTUnwrap(CGContext(data: nil, width: 2, height: 2, bitsPerComponent: 8, bytesPerRow: 8,
                                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.setFillColor(CGColor(gray: gray, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: 2, height: 2))
        let image = try XCTUnwrap(context.makeImage())
        let url = directory.appending(path: UUID().uuidString + ".png")
        let destination = try XCTUnwrap(CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(destination, image, nil)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        return url
    }

    private func fixture() async throws -> (AppModel, ConversationStore, URL) {
        TestURLProtocol.installAccountResponses()
        let directory = try fixtureTemporaryDirectory()
        directories.append(directory)
        let url = directory.appending(path: "chat.sqlite3")
        let store = try ConversationStore(url: url)
        let preferences = ChatPreferences(defaults: MemoryDefaults(suiteName: nil)!)
        preferences.serviceURL = fixtureServiceURL.absoluteString
        let model = AppModel(preferences: preferences, credentials: MemoryCredentials(), client: TestURLProtocol.client(), databaseURL: url, store: store,
                             images: GeneratedImageStore(root: directory.appending(path: "images")), aiConsent: ApprovedAIConsentFixture())
        await model.bootstrap()
        try await model.acceptSession(AuthSession(token: fixtureSessionToken, profile: fixtureProfile()), from: fixtureServiceURL)
        return (model, store, directory)
    }
}
