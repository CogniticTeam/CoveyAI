import Foundation
import ImageIO

/// Downloaded pictures, in a place the system may empty. Anything missing is fetched again.
actor ImageFileCache {
    private let root: URL
    init(root: URL = URL.cachesDirectory.appending(path: "Covey/images")) { self.root = root }

    private func file(_ image: String, _ variant: ImageVariant, _ owner: String) -> URL? {
        guard image.range(of: "^[A-Za-z0-9_-]{1,100}$", options: .regularExpression) != nil else { return nil }
        return root.appending(path: ChatPreferences.scope(owner), directoryHint: .isDirectory).appending(path: image + "." + variant.rawValue)
    }

    func data(_ image: String, _ variant: ImageVariant, owner: String) -> Data? {
        file(image, variant, owner).flatMap { try? Data(contentsOf: $0, options: .mappedIfSafe) }
    }

    func save(_ data: Data, _ image: String, _ variant: ImageVariant, owner: String) throws {
        guard let target = file(image, variant, owner) else { throw ChatError.storage }
        try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        #if os(iOS)
        try data.write(to: target, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try data.write(to: target, options: .atomic)
        #endif
    }

    /// The last list of templates in a language, with the tag that asks for a newer one.
    struct SavedTemplates: Codable { var catalog: ImageTemplateCatalog; var etag: String? }
    private func templatesFile(_ language: String) -> URL { root.appending(path: "templates-" + String(ChatPreferences.scope(language).prefix(16)) + ".json") }
    func templates(_ language: String) -> SavedTemplates? {
        (try? Data(contentsOf: templatesFile(language))).flatMap { try? JSONDecoder().decode(SavedTemplates.self, from: $0) }
    }
    func save(_ value: SavedTemplates, language: String) {
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try? JSONEncoder().encode(value).write(to: templatesFile(language), options: .atomic)
    }

    func remove(_ image: String, owner: String) {
        for variant in [ImageVariant.thumb, .preview, .original] { if let file = file(image, variant, owner) { try? FileManager.default.removeItem(at: file) } }
    }

    func clear(owner: String) { try? FileManager.default.removeItem(at: root.appending(path: ChatPreferences.scope(owner), directoryHint: .isDirectory)) }

    nonisolated static func isPicture(_ data: Data) -> Bool {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) > 0 else { return false }
        return CGImageSourceCopyPropertiesAtIndex(source, 0, nil) != nil
    }
}

/// Carries one job from this device to its end. Everything it learns goes through `changed`; it keeps no other state,
/// so a run that is cut short by the system starts again from the saved task.
@MainActor
final class ImageJobRun {
    private(set) var task: ImageTask
    /// The latest real preview. Held in memory only.
    private(set) var preview: Data?
    private let service: ImageService
    private let owner: String
    private let cache: ImageFileCache
    private let picture: (UUID) async throws -> ChatUploadData
    private let changed: (ImageTask) -> Void
    private let pause: @Sendable (Double) async throws -> Void
    private var work: Task<Void, Never>?
    private var cancelling: Task<Void, Never>?

    struct ChatUploadData: Sendable { let data: Data; let type: String }

    init(_ task: ImageTask, service: ImageService, owner: String, cache: ImageFileCache,
         picture: @escaping (UUID) async throws -> ChatUploadData,
         pause: @escaping @Sendable (Double) async throws -> Void = { try await Task.sleep(for: .seconds($0)) },
         changed: @escaping (ImageTask) -> Void) {
        self.task = task; self.service = service; self.owner = owner; self.cache = cache
        self.picture = picture; self.pause = pause; self.changed = changed
    }

    /// Returns when the job has ended, or when this run was stopped with the job still going on the server.
    func run() async {
        if task.begin() { changed(task) }
        let work = Task { @MainActor in
            do {
                if task.serverID == nil { try await submit() }
                if task.phase.isActive, task.result == nil { try await follow() }
                if task.phase == .finalizing, task.result != nil { try await fetch() }
            } catch is CancellationError {
            } catch { fail(error) }
        }
        self.work = work
        await withTaskCancellationHandler { await work.value } onCancel: { work.cancel() }
    }

    /// Asks the server to stop. The task ends only when the server says so, or if it never heard of the job.
    func cancel() {
        guard task.requestCancel() else { return }
        changed(task)
        guard let id = task.serverID else { return }
        sendCancel(id)
    }

    /// Stops following without touching the job, for a change of account.
    func abandon() { work?.cancel(); cancelling?.cancel() }

    private func sendCancel(_ id: String) {
        guard cancelling == nil else { return }
        cancelling = Task { @MainActor in
            defer { cancelling = nil }
            do {
                take(try await service.cancel(id))
                // Nothing more will come, so the connection need not wait for the server to close it.
                if task.phase.isTerminal { work?.cancel() }
            }
            catch { change { $0.cancelNotDelivered() } }
        }
    }

    private func change(_ body: (inout ImageTask) -> Void) {
        let before = task
        body(&task)
        if task != before { changed(task) }
    }

    private func take(_ job: ImageJob) { change { $0.merge(job) } }

    private func fail(_ error: Error) {
        if let refusal = error as? ImageToolRefusal {
            change { $0.refused(refusal.result); $0.fail(Self.reason(refusal.reason)) }
        } else { change { $0.fail(Self.reason(error)) } }
    }

    static func reason(_ error: Error) -> ImageTaskFailure {
        switch error {
        case ChatError.http(let status, let code, let detail):
            let retry = status == 408 || status >= 500 || ["rate_limited", "queue_full"].contains(code ?? "")
            return ImageTaskFailure(code: code ?? "http_\(status)", detail: detail.isEmpty ? nil : detail, canRetry: retry)
        case ChatError.fault: return ImageTaskFailure(code: "internal_error", canRetry: true)
        case is URLError: return ImageTaskFailure(code: "offline", canRetry: true)
        default: return ImageTaskFailure(code: "internal_error", canRetry: true)
        }
    }

    /// Worth another try with the same key: the answer may only have been lost on the way.
    private static func isPassing(_ error: Error) -> Bool {
        switch error {
        case let error as URLError: error.code != .cancelled
        case ChatError.fault: true
        case ChatError.http(let status, let code, _): status >= 500 && code != "image_service_disabled"
        default: false
        }
    }

    private func submit() async throws {
        while let next = task.uploads.first {
            let item = try await picture(next.attachment)
            let image = try await patiently { try await self.service.upload(item.data, type: item.type, conversation: self.task.request.conversationId, message: next.message) }
            // The person's own picture is already here; keep it, so showing where an edit came from needs no download.
            try? await cache.save(item.data, image.id, .preview, owner: owner)
            change { $0.uploaded(image.id) }
            if task.isCancelling { change { $0.cancelledLocally() }; return }
        }
        let sent = task
        let job: ImageJob
        do {
            job = try await patiently {
                if let repeats = sent.repeats { return try await self.service.retry(repeats, model: sent.request.model, key: sent.key) }
                return try await self.service.create(sent.request, key: sent.key)
            }
        } catch {
            if task.isCancelling { change { $0.cancelledLocally() }; return }
            throw error
        }
        take(job)
        if task.isCancelling, let id = task.serverID { sendCancel(id) }
    }

    private func patiently<T>(_ body: @escaping () async throws -> T) async throws -> T {
        for delay in [1.0, 2, 4] {
            do { return try await body() }
            catch {
                guard Self.isPassing(error), !task.isCancelling else { throw error }
                change { $0.connectionLost() }
                try await pause(delay)
            }
        }
        return try await body()
    }

    private func follow() async throws {
        guard let id = task.serverID else { return }
        var failures = 0
        while task.phase.isActive, task.result == nil {
            try Task.checkCancellation()
            do {
                if failures < 3 {
                    for try await event in service.events(id) {
                        failures = 0
                        switch event {
                        case .job(let job): take(job)
                        case .preview(let sequence, let data):
                            guard ImageFileCache.isPicture(data) else { continue }
                            change { if $0.takePreview(sequence: sequence) { preview = data } }
                        }
                        if !task.phase.isActive || task.result != nil { return }
                    }
                } else { take(try await service.job(id)) }
                if !task.phase.isActive || task.result != nil { return }
                failures += failures < 3 ? 1 : 0
            } catch {
                try Task.checkCancellation()
                // Signed out: the job goes on, and is picked up after signing in again.
                if (error as? ChatError)?.requiresLogin == true { throw CancellationError() }
                guard Self.isPassing(error) else { throw error }
                failures += 1
                change { $0.connectionLost() }
            }
            try await pause(failures < 3 ? [1.0, 2, 4][max(0, failures - 1)] : 3)
        }
    }

    /// The picture exists and has been paid for, so this goes on until it is here or the server says it is gone.
    private func fetch() async throws {
        guard let image = task.result else { return }
        var delay = 1.0
        while true {
            try Task.checkCancellation()
            if let ready = await cache.data(image.id, .preview, owner: owner), ImageFileCache.isPicture(ready) { break }
            do {
                let data = try await service.content(image.id, .preview)
                guard ImageFileCache.isPicture(data) else { throw ChatError.malformedResponse(L10n.text("无法读取生成的图片。")) }
                try await cache.save(data, image.id, .preview, owner: owner)
                break
            } catch {
                guard Self.isPassing(error) else { throw error }
                change { $0.connectionLost() }
                try await pause(delay)
                delay = min(15, delay * 2)
            }
        }
        let made = task
        change { $0.displayed() }
        if task.phase == .completed { ImageProgress.finished(made) }
        preview = nil
    }
}
