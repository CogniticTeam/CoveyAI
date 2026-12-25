import Foundation

/// Background generation: the service goes on writing an official model's reply after the app has left, and keeps it
/// until the app has it. Every piece has a number, so reading can stop anywhere and go on from the next piece.
///
/// Only replies that go through the Covey gateway use this. A model with the person's own key never does: the key
/// stays on the phone.
struct ReplyTaskOptions: Sendable {
    /// Also the request's own number: sending it twice neither writes nor charges twice.
    let id: String
    let conversation: UUID
    /// Ask for a notification when the reply ends while nobody is reading.
    var notify = true
    /// Nothing is sent: what the service has is read from the first piece.
    var resume = false
    let gate: ReplyTaskGate
    /// The service has no background generation (an older one): the plain request was made instead.
    var unavailable: @Sendable () -> Void = {}
}

/// Lets go of the connection before iOS suspends the app, so that the service knows nobody is reading and can send
/// the notification, and takes it up again when the app is back.
final class ReplyTaskGate: @unchecked Sendable {
    private let lock = NSLock()
    private var paused = false
    private var connection: URLSessionTask?

    var isPaused: Bool { lock.withLock { paused } }

    func pause() {
        let open = lock.withLock { () -> URLSessionTask? in
            paused = true
            defer { connection = nil }
            return connection
        }
        open?.cancel()
    }

    func resume() { lock.withLock { paused = false } }

    /// False when reading was paused in the meantime; the connection is closed then.
    fileprivate func attach(_ task: URLSessionTask) -> Bool {
        let accepted = lock.withLock { () -> Bool in
            if paused { return false }
            connection = task
            return true
        }
        if !accepted { task.cancel() }
        return accepted
    }

    fileprivate func detach() { lock.withLock { connection = nil } }
}

struct ReplyTaskService: Sendable {
    let client: HTTPClient

    static func tasks(_ origin: URL) -> URL { origin.appending(path: "tochat/v1/tasks") }

    private struct Ended: Decodable { let state: String }
    private enum Step: Error { case again, unavailable }

    /// The reply's `data:` payloads, in order, each exactly once, however often the connection is lost on the way.
    /// `plain` makes the ordinary request, for a service without background generation.
    func payloads(origin: URL, token: String, task: ReplyTaskOptions, body: Data, headers: [String: String], maxEventBytes: Int,
                  plain: @escaping @Sendable () -> AsyncThrowingStream<String, Error>) -> AsyncThrowingStream<String, Error> {
        AsyncThrowingStream(bufferingPolicy: .unbounded) { continuation in
            let work = Task {
                var last = 0, started = task.resume, sent = false, failures = 0, ended = false, finished = false, unnumbered = false
                func emit(_ payload: String) throws {
                    if case .terminated = continuation.yield(payload) { throw CancellationError() }
                }
                do {
                    reading: while true {
                        try Task.checkCancellation()
                        while task.gate.isPaused { try await Task.sleep(for: .milliseconds(250)) }
                        do {
                            var url = Self.tasks(origin), send = headers
                            send["Accept"] = "text/event-stream"
                            if started {
                                url = url.appending(path: task.id).appending(path: "events").appending(queryItems: [URLQueryItem(name: "after", value: String(last))])
                            } else {
                                url = url.appending(queryItems: [URLQueryItem(name: "after", value: String(last))])
                                send["x-covey-conversation-id"] = task.conversation.uuidString
                                if task.notify { send["x-covey-notify"] = "1" }
                            }
                            if !started { sent = true }
                            let (bytes, response) = try await client.bytes(at: url, method: started ? "GET" : "POST", token: token,
                                                                           body: started ? nil : body, headers: started ? ["Accept": "text/event-stream"] : send, timeout: 45)
                            defer { bytes.task.cancel(); task.gate.detach() }
                            guard task.gate.attach(bytes.task) else { throw Step.again }
                            guard (200..<300).contains(response.statusCode) else {
                                var data = Data()
                                for try await byte in bytes { data.append(byte); if data.count >= 16384 { break } }
                                let failure = HTTPClient.responseError(response, data: data, secret: token)
                                if case .http(404, _, _) = failure {
                                    // Sending: a service without background generation, switched off or older. Reading: the
                                    // reply was deleted, or its seven days are over.
                                    if !started { throw Step.unavailable }
                                    throw ChatError.interrupted
                                }
                                // The gateway's own refusals (allowance, limits, sign-in) are final; a busy server is not.
                                if started, response.statusCode >= 500 || response.statusCode == 429 { throw Step.again }
                                throw failure
                            }
                            guard response.value(forHTTPHeaderField: "Content-Type")?.lowercased().contains("text/event-stream") == true else {
                                throw ChatError.malformedResponse(L10n.text("模型没有返回流式响应，请检查接口地址及模型配置。"))
                            }
                            started = true
                            var line = [UInt8](), number: Int?, name = "", data: String?
                            for try await byte in bytes {
                                if byte != 10 {
                                    guard line.count < maxEventBytes else { throw ChatError.invalidResponse(L10n.text("回复超出接收限制，已保留收到的内容。")) }
                                    line.append(byte)
                                    continue
                                }
                                if line.last == 13 { line.removeLast() }
                                let text = String(decoding: line, as: UTF8.self)
                                line.removeAll(keepingCapacity: true)
                                if text.hasPrefix("id:") { number = Int(text.dropFirst(3).trimmingCharacters(in: .whitespaces)) }
                                else if text.hasPrefix("event:") { name = text.dropFirst(6).trimmingCharacters(in: .whitespaces) }
                                else if text.hasPrefix("data:") { data = String(text.dropFirst(text.hasPrefix("data: ") ? 6 : 5)) }
                                guard text.isEmpty else { continue }
                                defer { number = nil; name = ""; data = nil }
                                if name == "done" {
                                    finished = true
                                    let state = data.flatMap { try? JSONDecoder().decode(Ended.self, from: Data($0.utf8)) }?.state
                                    // Stopped elsewhere, or cut by the provider or a restart: what came is kept, the caller says it is incomplete.
                                    if state != "completed", !ended { throw ChatError.interrupted }
                                    break reading
                                }
                                // Pieces without a number: something on the way answered with the plain reply. It is read as it is.
                                if number == nil, let data { unnumbered = true; finished = true; try emit(data); continue }
                                guard let number, let data, number > last else { continue }
                                last = number; failures = 0
                                if data.trimmingCharacters(in: .whitespaces) == "[DONE]" { ended = true }
                                try emit(data)
                            }
                            if unnumbered { break reading }
                            throw Step.again
                        } catch Step.unavailable {
                            task.unavailable()
                            finished = true
                            for try await payload in plain() { try emit(payload) }
                            break reading
                        } catch let error as ChatError {
                            throw error
                        } catch is CancellationError {
                            throw CancellationError()
                        } catch {
                            // The connection: lost on the way, closed for the background, or the server was restarted.
                            try Task.checkCancellation()
                            failures += 1
                            // About ten minutes of trying while the app is awake; time spent suspended does not count.
                            if failures > 130 { throw error is Step ? ChatError.interrupted : error }
                            if !task.gate.isPaused { try await Task.sleep(for: .milliseconds(failures < 4 ? 400 * failures : 5000)) }
                        }
                    }
                    continuation.finish()
                } catch {
                    // Leaving the reply unread is not a stop; giving it up is.
                    if Task.isCancelled, started || sent, !finished, !ended {
                        Task.detached { await self.stop(origin: origin, token: token, id: task.id) }
                    }
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in work.cancel() }
        }
    }

    /// Ends the provider's work. What was written is kept and charged, as for any stopped reply.
    func stop(origin: URL, token: String, id: String) async {
        for attempt in 0..<4 {
            if attempt > 0 { try? await Task.sleep(for: .seconds(Double(attempt) * 2)) }
            let url = Self.tasks(origin).appending(path: id).appending(path: "stop")
            guard let answer = try? await client.response(at: url, method: "POST", token: token, timeout: 15) else { continue }
            if answer.response.statusCode < 500 { return }
        }
    }

    /// "I have it": the service deletes the reply now. True when nothing is kept there any more.
    func acknowledge(origin: URL, token: String, id: String) async -> Bool {
        guard let answer = try? await client.response(at: Self.tasks(origin).appending(path: id), method: "DELETE", token: token, timeout: 15) else { return false }
        return (200..<300).contains(answer.response.statusCode) || answer.response.statusCode == 404
    }

    /// With the conversation, whatever the service still keeps of it.
    func forget(origin: URL, token: String, conversation: UUID) async {
        let url = Self.tasks(origin).appending(queryItems: [URLQueryItem(name: "conversation", value: conversation.uuidString)])
        _ = try? await client.response(at: url, method: "DELETE", token: token, timeout: 15)
    }
}

/// What this phone still expects from the service. Kept on the phone only, never synced: after the app was closed in
/// the middle of a reply this is how it finds the rest.
struct PendingReply: Codable, Equatable, Sendable {
    let task: String
    let owner: String
    let origin: String
    let conversation: UUID
    let message: UUID
    let model: String
    let imageTools: Bool
    /// How much of the message was there before this request: a reply with pictures is several requests.
    let textBefore: Int
    let reasoningBefore: Int
    let startedAt: Date
}

struct ReplyTaskLedger: @unchecked Sendable {
    private struct Finished: Codable, Equatable { let task: String; let owner: String; let origin: String }
    private let defaults: UserDefaults
    private static let pendingKey = "chat.replyTasks.pending", finishedKey = "chat.replyTasks.finished"
    /// The service keeps a finished reply for seven days.
    static let lifetime: TimeInterval = 7 * 86400

    init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    private func read<T: Decodable>(_ key: String) -> [T] {
        guard let data = defaults.data(forKey: key) else { return [] }
        return (try? JSONDecoder().decode([T].self, from: data)) ?? []
    }
    private func write<T: Encodable>(_ rows: [T], _ key: String) {
        if rows.isEmpty { defaults.removeObject(forKey: key) } else { defaults.set(try? JSONEncoder().encode(rows), forKey: key) }
    }

    /// The request that a message is being written by now. An earlier one of the same message is over.
    func begin(_ reply: PendingReply) {
        var rows: [PendingReply] = read(Self.pendingKey)
        for old in rows where old.message == reply.message { finish(task: old.task, owner: old.owner, origin: old.origin) }
        rows.removeAll { $0.message == reply.message }
        rows.append(reply)
        write(Array(rows.suffix(64)), Self.pendingKey)
    }

    func pending(owner: String, conversation: UUID) -> PendingReply? {
        (read(Self.pendingKey) as [PendingReply]).last { $0.owner == owner && $0.conversation == conversation && Date().timeIntervalSince($0.startedAt) < Self.lifetime + 3600 }
    }

    /// Nothing is expected for this message any more; what the service keeps of it can go.
    func finish(message: UUID) {
        var rows: [PendingReply] = read(Self.pendingKey)
        for row in rows where row.message == message { finish(task: row.task, owner: row.owner, origin: row.origin) }
        rows.removeAll { $0.message == message }
        write(rows, Self.pendingKey)
    }

    /// The plain request was made instead: there is nothing at the service.
    func drop(task: String) {
        var rows: [PendingReply] = read(Self.pendingKey)
        rows.removeAll { $0.task == task }
        write(rows, Self.pendingKey)
    }

    func finish(task: String, owner: String, origin: String) {
        var rows: [Finished] = read(Self.finishedKey)
        let row = Finished(task: task, owner: owner, origin: origin)
        if !rows.contains(row) { rows.append(row) }
        write(Array(rows.suffix(200)), Self.finishedKey)
    }

    func finished(owner: String, origin: String) -> [String] {
        (read(Self.finishedKey) as [Finished]).filter { $0.owner == owner && $0.origin == origin }.map(\.task)
    }

    func acknowledged(_ task: String) {
        var rows: [Finished] = read(Self.finishedKey)
        rows.removeAll { $0.task == task }
        write(rows, Self.finishedKey)
    }

    func forget(owner: String) {
        write((read(Self.pendingKey) as [PendingReply]).filter { $0.owner != owner }, Self.pendingKey)
        write((read(Self.finishedKey) as [Finished]).filter { $0.owner != owner }, Self.finishedKey)
    }
}
