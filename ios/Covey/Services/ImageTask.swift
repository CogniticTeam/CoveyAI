import Foundation

/// Where an image job stands. Only the server's answers, the network and the person move it; no timer does.
enum ImageTaskPhase: String, Codable, Sendable {
    case idle, preparing, queued, generating, previewing, finalizing, completed, failed, cancelled

    var isTerminal: Bool { self == .completed || self == .failed || self == .cancelled }
    var isActive: Bool { self != .idle && !isTerminal }
}

struct ImageTaskFailure: Codable, Equatable, Sendable {
    var code: String
    /// The server's own sentence, already in the person's language.
    var detail: String?
    var canRetry: Bool
}

/// One job in a conversation, saved with its message, so it can be picked up again after a relaunch.
struct ImageTask: Codable, Equatable, Identifiable, Sendable {
    /// Made on this device before the first request and sent as the idempotency key: a repeat is the same job.
    let id: UUID
    var request: ImageJobRequest
    let createdAt: Date
    /// Set when this job repeats an earlier one: the server copies its inputs.
    var repeats: String?
    /// Pictures on this device that the server has not received yet.
    private(set) var uploads: [Upload] = []
    private(set) var serverID: String?
    private(set) var phase: ImageTaskPhase = .idle
    private(set) var expected: ImageAspect?
    private(set) var ahead: Int?
    private(set) var result: RemoteImage?
    private(set) var failure: ImageTaskFailure?
    /// What the chat model is told about the outcome.
    private(set) var toolResult: String?
    private(set) var isEditing: Bool
    /// Whether stopping now gives the allowance back, as the server last said. Nothing is used before it has the job.
    private(set) var refundsOnCancel = true
    /// Whether an ended job used the allowance; nil when the server did not say.
    private(set) var usedAllowance: Bool?
    private(set) var isCancelling = false
    /// When the work on the picture was first seen under way, by this device's clock. The estimate of how far it is counts from here.
    private(set) var workBegan: Date?
    private(set) var isReconnecting = false
    private var lastSequence = 0
    private var serverAllowsCancel = true
    private var previewSequence = 0

    /// A finished picture from another device.
    init(finished image: RemoteImage) {
        self.init(request: ImageJobRequest(model: image.model, prompt: image.prompt), repeats: nil,
                  createdAt: image.createdAt.map { Date(timeIntervalSince1970: $0 / 1000) } ?? Date())
        serverID = image.jobId; result = image; phase = .completed; isEditing = image.parentId != nil
    }

    /// `message` is the synced id of the message it is attached to; the server keeps the picture as long as that.
    struct Upload: Codable, Equatable, Sendable { let attachment: UUID; let role: ImageInput.Role; var message: String? }

    init(id: UUID = UUID(), request: ImageJobRequest, uploads: [Upload] = [], repeats: String? = nil, createdAt: Date = Date()) {
        self.id = id; self.request = request; self.uploads = uploads; self.repeats = repeats; self.createdAt = createdAt
        isEditing = request.inputs?.isEmpty == false || !uploads.isEmpty
    }

    /// Some services call every tool call `call_0`, so the call's id alone would not do.
    var key: String {
        guard let call = request.tool else { return id.uuidString.lowercased() }
        return "tool-" + String(ChatPreferences.scope("\(request.conversationId ?? ""):\(request.messageId ?? ""):\(call.callId)").prefix(32))
    }
    var canCancel: Bool { phase.isActive && phase != .finalizing && !isCancelling && serverAllowsCancel }
    var canRetry: Bool { phase == .cancelled || (phase == .failed && failure?.canRetry == true) }
    /// The shape to draw: what arrived, then what is coming, then what was asked for.
    var aspect: ImageAspect { result?.aspect ?? expected ?? request.aspectRatio.flatMap(ImageAspect.init) ?? .waiting }
    /// Pixels of the picture that is coming; 0 while only its shape is known.
    var expectedPixels: Int { (expected ?? result?.aspect).map { $0.width * $0.height }.map { $0 > 10_000 ? $0 : 0 } ?? 0 }
    /// The image this one is made from.
    var sourceImageID: String? { result?.parentId ?? request.base?.imageId }

    /// Leaves `idle`. False when the job was already sent, so one tap never makes two requests.
    mutating func begin() -> Bool {
        guard phase == .idle else { return false }
        phase = .preparing
        return true
    }

    /// Takes the server's view of the job. Older snapshots, other jobs and anything after the end change nothing.
    @discardableResult
    mutating func merge(_ job: ImageJob) -> Bool {
        guard phase.isActive, serverID == nil || serverID == job.id else { return false }
        isReconnecting = false
        guard job.seq > lastSequence else { return false }
        serverID = job.id; lastSequence = job.seq
        expected = job.expectedSize ?? expected
        ahead = job.queue?.ahead
        refundsOnCancel = job.refundOnCancel ?? refundsOnCancel
        serverAllowsCancel = job.cancellable ?? true
        if ["completed", "failed", "cancelled"].contains(job.state) { usedAllowance = job.allowance.map { $0 == "charged" } }
        if let inputs = job.inputs { isEditing = !inputs.isEmpty; if request.inputs == nil { request.inputs = inputs } }
        if let prompt = job.prompt { request.prompt = prompt }
        if let model = job.model { request.model = model }
        if let result = job.tool?.result { toolResult = result }
        switch job.state {
        case "preparing": phase = .preparing
        case "queued": phase = .queued
        case "generating", "editing": if phase != .previewing { phase = .generating }; if workBegan == nil { workBegan = Date() }
        case "previewing": break // Shown once a preview has really arrived.
        case "finalizing": phase = .finalizing; if workBegan == nil { workBegan = Date() }
        case "completed":
            guard let image = job.images?.first else {
                fail(ImageTaskFailure(code: "internal_error", canRetry: true)); return true
            }
            // Finished on the server. It is finished here once this device can draw it.
            result = image
            phase = .finalizing
        case "failed":
            fail(ImageTaskFailure(code: job.error?.code ?? "internal_error", detail: job.error?.detail, canRetry: job.error?.retryable ?? true))
        case "cancelled": finish(.cancelled)
        default: break
        }
        return true
    }

    /// A real picture from the provider, before the final one.
    mutating func takePreview(sequence: Int) -> Bool {
        guard phase == .generating || phase == .previewing || phase == .queued || phase == .preparing, sequence > previewSequence else { return false }
        previewSequence = sequence; phase = .previewing; isReconnecting = false
        return true
    }

    /// The result is on this device and can be drawn.
    @discardableResult
    mutating func displayed() -> Bool {
        guard phase == .finalizing, result != nil else { return false }
        finish(.completed)
        return true
    }

    /// The job never reached the server, or its result cannot be had.
    mutating func fail(_ reason: ImageTaskFailure) {
        guard phase.isActive else { return }
        failure = reason
        finish(.failed)
    }

    /// What the server's list says about a picture that is already here.
    mutating func markPresent(as image: RemoteImage) { result?.deleted = nil; if let owner = image.conversationId { result?.conversationId = owner } }

    /// Leaves the entry in the conversation without its picture.
    mutating func markDeleted(_ image: String) -> Bool {
        guard result?.id == image, result?.deleted != true else { return false }
        result?.deleted = true
        return true
    }

    mutating func refused(_ result: String) { toolResult = result }

    mutating func requestCancel() -> Bool {
        guard canCancel else { return false }
        isCancelling = true
        return true
    }
    /// The request to stop did not get through; the job is still running.
    mutating func cancelNotDelivered() { isCancelling = false }
    /// Stopped before the server had heard of it.
    mutating func cancelledLocally() { if phase == .preparing, serverID == nil { usedAllowance = false; finish(.cancelled) } }

    mutating func connectionLost() { if phase.isActive { isReconnecting = true } }

    mutating func uploaded(_ image: String) {
        guard let next = uploads.first else { return }
        uploads.removeFirst()
        request.inputs = (request.inputs ?? []) + [ImageInput(imageId: image, role: next.role)]
    }

    /// The same request as a new job. This one keeps its outcome.
    func again() -> ImageTask {
        // Never confirmed by the server, so it may be running there: the same key finds it instead of paying twice.
        guard serverID != nil else { return ImageTask(id: id, request: request, uploads: uploads, repeats: repeats) }
        var copy = request
        copy.tool = nil
        return ImageTask(request: copy, repeats: serverID)
    }

    private mutating func finish(_ outcome: ImageTaskPhase) {
        phase = outcome
        isCancelling = false; isReconnecting = false; ahead = nil
    }
}
