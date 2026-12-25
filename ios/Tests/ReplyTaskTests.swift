import XCTest
@testable import CoveyChatCore

/// Background generation as the phone sees it: every piece once, in order, whatever happens to the connection.
final class ReplyTaskTests: XCTestCase {
    private let origin = URL(string: "https://covey.test")!

    private func read(_ task: ReplyTaskOptions, plain: [String] = []) async throws -> [String] {
        let service = ReplyTaskService(client: ReplyTaskProtocol.client())
        var payloads: [String] = []
        let stream = service.payloads(origin: origin, token: "session", task: task, body: Data("{}".utf8), headers: ["x-tochat-request-id": task.id], maxEventBytes: 1_048_576) {
            AsyncThrowingStream { continuation in
                for payload in plain { continuation.yield(payload) }
                continuation.finish()
            }
        }
        for try await payload in stream { payloads.append(payload) }
        return payloads
    }

    private func pieces(_ range: ClosedRange<Int>) -> String { range.map { "id: \($0)\ndata: piece\($0)\n\n" }.joined() }
    private let done = "id: 6\ndata: [DONE]\n\nevent: done\ndata: {\"state\":\"completed\"}\n\n"

    func testALostConnectionIsReadOnFromTheNextPiece() async throws {
        ReplyTaskProtocol.install { request in
            if request.httpMethod == "POST" { return .init(body: self.pieces(1...3), fails: true) }
            XCTAssertEqual(request.url?.path, "/tochat/v1/tasks/task-0001/events")
            // Whatever of the broken connection was not read is asked for again; a piece sent twice must not show twice.
            let after = Int(request.url?.query?.replacingOccurrences(of: "after=", with: "") ?? "") ?? -1
            XCTAssertTrue((0...3).contains(after))
            return .init(body: ": ping\n\n" + self.pieces(max(1, after)...5) + self.done)
        }
        let payloads = try await read(ReplyTaskOptions(id: "task-0001", conversation: UUID(), gate: ReplyTaskGate()))
        XCTAssertEqual(payloads, ["piece1", "piece2", "piece3", "piece4", "piece5", "[DONE]"])
        let first = try XCTUnwrap(ReplyTaskProtocol.requests.first)
        XCTAssertEqual(first.url?.path, "/tochat/v1/tasks")
        XCTAssertEqual(first.value(forHTTPHeaderField: "x-covey-notify"), "1")
        XCTAssertEqual(first.value(forHTTPHeaderField: "x-tochat-request-id"), "task-0001")
        XCTAssertEqual(ReplyTaskProtocol.requests.map(\.httpMethod), ["POST", "GET"])
    }

    func testAReplyLeftBehindIsReadFromItsFirstPieceWithoutSendingAnything() async throws {
        ReplyTaskProtocol.install { request in
            XCTAssertEqual(request.httpMethod, "GET")
            XCTAssertEqual(request.url?.query, "after=0")
            return .init(body: self.pieces(1...5) + self.done)
        }
        let payloads = try await read(ReplyTaskOptions(id: "task-0002", conversation: UUID(), resume: true, gate: ReplyTaskGate()))
        XCTAssertEqual(payloads.count, 6)
        XCTAssertEqual(ReplyTaskProtocol.requests.count, 1)
    }

    func testAnOlderServiceGetsThePlainRequest() async throws {
        let declined = expectation(description: "told")
        ReplyTaskProtocol.install { _ in .init(status: 404, type: "application/json", body: "{\"code\":\"background_unavailable\",\"detail\":\"Not Found\"}") }
        var task = ReplyTaskOptions(id: "task-0003", conversation: UUID(), gate: ReplyTaskGate())
        task.unavailable = { declined.fulfill() }
        let payloads = try await read(task, plain: ["plain1", "[DONE]"])
        XCTAssertEqual(payloads, ["plain1", "[DONE]"])
        await fulfillment(of: [declined], timeout: 2)
        XCTAssertEqual(ReplyTaskProtocol.requests.count, 1, "nothing is retried or stopped")
    }

    func testARefusalIsFinalAndAReplyThatIsGoneSaysSo() async throws {
        ReplyTaskProtocol.install { _ in .init(status: 429, type: "application/json", body: "{\"code\":\"concurrent_limit\",\"detail\":\"busy\"}") }
        do { _ = try await read(ReplyTaskOptions(id: "task-0004", conversation: UUID(), gate: ReplyTaskGate())); XCTFail("refused") }
        catch ChatError.http(let status, let code, _) { XCTAssertEqual(status, 429); XCTAssertEqual(code, "concurrent_limit") }
        XCTAssertEqual(ReplyTaskProtocol.requests.count, 1)

        ReplyTaskProtocol.install { _ in .init(status: 404, type: "application/json", body: "{\"detail\":\"Not Found\"}") }
        do { _ = try await read(ReplyTaskOptions(id: "task-0005", conversation: UUID(), resume: true, gate: ReplyTaskGate())); XCTFail("gone") }
        catch { XCTAssertEqual(error as? ChatError, .interrupted) }
    }

    func testAReplyCutAtTheServiceKeepsWhatCameAndIsIncomplete() async throws {
        ReplyTaskProtocol.install { _ in .init(body: self.pieces(1...2) + "event: done\ndata: {\"state\":\"interrupted\"}\n\n") }
        let service = ReplyTaskService(client: ReplyTaskProtocol.client())
        var payloads: [String] = []
        do {
            for try await payload in service.payloads(origin: origin, token: "session", task: ReplyTaskOptions(id: "task-0006", conversation: UUID(), gate: ReplyTaskGate()),
                                                      body: Data(), headers: [:], maxEventBytes: 4096, plain: { AsyncThrowingStream { $0.finish() } }) { payloads.append(payload) }
            XCTFail("incomplete")
        } catch { XCTAssertEqual(error as? ChatError, .interrupted) }
        XCTAssertEqual(payloads, ["piece1", "piece2"])
    }

    func testGivingAReplyUpStopsItAndLeavingForTheBackgroundDoesNot() async throws {
        // The first connection stays open after two pieces, as a reply still being written does.
        ReplyTaskProtocol.install { request in
            if request.url?.path.hasSuffix("/stop") == true { return .init(type: "application/json", body: "{}") }
            if request.httpMethod == "POST" { return .init(body: self.pieces(1...2), stays: true) }
            return .init(body: self.pieces(3...5) + self.done)
        }
        let gate = ReplyTaskGate()
        let service = ReplyTaskService(client: ReplyTaskProtocol.client())
        let stream = service.payloads(origin: origin, token: "session", task: ReplyTaskOptions(id: "task-0007", conversation: UUID(), gate: gate),
                                      body: Data("{}".utf8), headers: [:], maxEventBytes: 4096, plain: { AsyncThrowingStream { $0.finish() } })
        var iterator = stream.makeAsyncIterator()
        let one = try await iterator.next(), two = try await iterator.next()
        XCTAssertEqual([one, two], ["piece1", "piece2"])
        // Background: the connection is closed, nothing is stopped, and nothing is asked for until the app is back.
        gate.pause()
        try await Task.sleep(for: .milliseconds(700))
        XCTAssertEqual(ReplyTaskProtocol.requests.map(\.httpMethod), ["POST"])
        gate.resume()
        var rest: [String] = []
        while let payload = try await iterator.next() { rest.append(payload) }
        XCTAssertEqual(rest, ["piece3", "piece4", "piece5", "[DONE]"])
                XCTAssertEqual(ReplyTaskProtocol.requests.last(where: { $0.httpMethod == "GET" })?.url?.query, "after=2", "read on from the piece after the last one seen")
        XCTAssertFalse(ReplyTaskProtocol.requests.contains { $0.url?.path.hasSuffix("/stop") == true })

        // Stop: the reader goes away in the middle and the service is told to end the work.
        ReplyTaskProtocol.install { request in
            if request.url?.path.hasSuffix("/stop") == true { return .init(type: "application/json", body: "{}") }
            return .init(body: self.pieces(1...2), stays: true)
        }
        let reading = Task {
            for try await _ in service.payloads(origin: self.origin, token: "session", task: ReplyTaskOptions(id: "task-0008", conversation: UUID(), gate: ReplyTaskGate()),
                                                body: Data("{}".utf8), headers: [:], maxEventBytes: 4096, plain: { AsyncThrowingStream { $0.finish() } }) {}
        }
        try await Task.sleep(for: .milliseconds(400))
        reading.cancel()
        _ = try? await reading.value
        for _ in 0..<40 where !ReplyTaskProtocol.requests.contains(where: { $0.url?.path == "/tochat/v1/tasks/task-0008/stop" }) { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertTrue(ReplyTaskProtocol.requests.contains { $0.url?.path == "/tochat/v1/tasks/task-0008/stop" && $0.httpMethod == "POST" })
    }

    func testTheLedgerRemembersOneRequestForAMessageUntilItIsAcknowledged() {
        let defaults = UserDefaults(suiteName: "reply-ledger-" + UUID().uuidString)!
        let ledger = ReplyTaskLedger(defaults: defaults), conversation = UUID(), message = UUID()
        func reply(_ task: String, text: Int = 0) -> PendingReply {
            PendingReply(task: task, owner: "me", origin: "https://covey.test", conversation: conversation, message: message, model: "official-x", imageTools: false,
                         textBefore: text, reasoningBefore: 0, startedAt: Date())
        }
        ledger.begin(reply("first"))
        ledger.begin(reply("second", text: 40))
        XCTAssertEqual(ledger.pending(owner: "me", conversation: conversation)?.task, "second")
        XCTAssertNil(ledger.pending(owner: "someone else", conversation: conversation))
        XCTAssertEqual(ledger.finished(owner: "me", origin: "https://covey.test"), ["first"], "the earlier request of a reply with pictures is over")
        ledger.finish(message: message)
        XCTAssertNil(ledger.pending(owner: "me", conversation: conversation))
        XCTAssertEqual(ledger.finished(owner: "me", origin: "https://covey.test"), ["first", "second"])
        ledger.acknowledged("first"); ledger.acknowledged("second")
        XCTAssertEqual(ledger.finished(owner: "me", origin: "https://covey.test"), [])

        var written = ChatMessage(role: .assistant, text: String(repeating: "a", count: 40) + "partly written", status: .stopped)
        written.readAgain(from: reply("second", text: 40))
        XCTAssertEqual(written.text.count, 40)
        XCTAssertEqual(written.status, .streaming)
    }
}

private final class ReplyTaskProtocol: URLProtocol, @unchecked Sendable {
    struct Answer {
        var status = 200, type = "text/event-stream", body = ""
        /// The connection breaks after the body.
        var fails = false
        /// The connection stays open after the body.
        var stays = false
    }
    private static let lock = NSLock()
    nonisolated(unsafe) private static var handler: ((URLRequest) -> Answer)?
    nonisolated(unsafe) private static var captured: [URLRequest] = []

    static func install(_ handler: @escaping (URLRequest) -> Answer) { lock.withLock { self.handler = handler; captured = [] } }
    static var requests: [URLRequest] { lock.withLock { captured } }
    static func client() -> HTTPClient {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ReplyTaskProtocol.self]
        return HTTPClient(session: URLSession(configuration: configuration))
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let answer = Self.lock.withLock { () -> Answer? in Self.captured.append(request); return Self.handler?(request) }
        guard let answer, let url = request.url,
              let response = HTTPURLResponse(url: url, statusCode: answer.status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": answer.type]) else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse)); return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(answer.body.utf8))
        if answer.stays { return }
        if answer.fails { client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost)) }
        else { client?.urlProtocolDidFinishLoading(self) }
    }
    override func stopLoading() {}
}
