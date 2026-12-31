import Foundation

// Wire types of docs/image-generation/protocol-v1.md. Unknown fields and states are allowed everywhere.

struct ImageAspect: Codable, Equatable, Hashable, Sendable {
    let width: Int
    let height: Int
    init(width: Int, height: Int) { self.width = width; self.height = height }
    /// "3:4"; nil for "auto" and anything else without two sides.
    init?(_ label: String) {
        let parts = label.split(separator: ":").compactMap { Int($0) }
        guard parts.count == 2, parts.allSatisfy({ $0 > 0 }) else { return nil }
        self.init(width: parts[0], height: parts[1])
    }
    var ratio: Double { height > 0 && width > 0 ? Double(width) / Double(height) : 1 }
    var label: String { "\(width):\(height)" }
    /// The shape the waiting field takes while the model chooses the size itself, as in the reference.
    static let waiting = ImageAspect(width: 2, height: 3)
}

/// A company that receives the person's words and pictures. It is named in the consent question.
struct ImageCompany: Codable, Equatable, Hashable, Sendable { let id: String; let name: String }

/// What is known about the image service. The page and its tab are there in every case; this only changes what the page says.
enum ImageServiceState: Equatable, Sendable {
    /// Nothing known yet, and no answer kept from an earlier visit.
    case unknown
    case ready
    /// No answer, and none from an earlier visit either.
    case unreachable
    /// The service itself said that it is switched off.
    case closed
}

struct ImageCapabilities: Decodable, Equatable, Sendable {
    let enabled: Bool
    var defaultModel: String?
    var models: [ImageModelInfo]
    /// Companies that only carry the data on its way to the model.
    var transit: [ImageCompany]
    var limits: Limits

    struct Limits: Decodable, Equatable, Sendable {
        var uploadBytes = 20 * 1024 * 1024
        var uploadPixels = 36_000_000
        var promptCharacters = 4_000
        var regionsPerImage = 8
        private enum Keys: String, CodingKey { case uploadBytes, uploadPixels, promptCharacters, regionsPerImage }
        init() {}
        init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: Keys.self)
            uploadBytes = try values.decodeIfPresent(Int.self, forKey: .uploadBytes) ?? uploadBytes
            uploadPixels = try values.decodeIfPresent(Int.self, forKey: .uploadPixels) ?? uploadPixels
            promptCharacters = try values.decodeIfPresent(Int.self, forKey: .promptCharacters) ?? promptCharacters
            regionsPerImage = try values.decodeIfPresent(Int.self, forKey: .regionsPerImage) ?? regionsPerImage
        }
    }
    private enum Keys: String, CodingKey { case enabled, defaultModel, models, transit, limits }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: Keys.self)
        enabled = try values.decode(Bool.self, forKey: .enabled)
        defaultModel = try values.decodeIfPresent(String.self, forKey: .defaultModel)
        // Nobody can agree to an unnamed company, so a model without one is not offered.
        models = (try values.decodeIfPresent([ImageModelInfo].self, forKey: .models) ?? []).filter { $0.provider != nil }
        transit = try values.decodeIfPresent([ImageCompany].self, forKey: .transit) ?? []
        limits = try values.decodeIfPresent(Limits.self, forKey: .limits) ?? Limits()
    }
}

/// What a model can do. Anything the server does not mention is treated as missing, and gets no button.
struct ImageModelInfo: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    var tagline: String?
    /// The service words it in Chinese and English only.
    var shownTagline: String? {
        switch id.split(separator: "-").last {
        case "flash": L10n.text("速度快，用量低")
        case "pro": L10n.text("画质更高，用量更多")
        default: tagline
        }
    }
    /// Who makes the pictures.
    var provider: ImageCompany?
    var allowed: Bool
    var minimumPlan: String?
    var canEdit = false
    var canMarkBox = false
    var canMarkPoint = false
    var maxInputImages = 0
    var aspects: [ImageAspect] = []
    var resolutions: [Resolution] = []

    struct Resolution: Decodable, Equatable, Identifiable, Sendable {
        struct Usage: Decodable, Equatable, Sendable { var multiple: Double?; var fiveHourPercent: Double? }
        let id: String
        var isDefault: Bool
        var usage: Usage?
        private enum Keys: String, CodingKey { case id, usage; case isDefault = "default" }
        init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: Keys.self)
            id = try values.decode(String.self, forKey: .id)
            isDefault = try values.decodeIfPresent(Bool.self, forKey: .isDefault) ?? false
            usage = try values.decodeIfPresent(Usage.self, forKey: .usage)
        }
    }
    private struct Abilities: Decodable {
        var edit: Bool?; var imageToImage: Bool?; var regionBox: Bool?; var regionPoint: Bool?; var maxInputImages: Int?
    }
    private enum Keys: String, CodingKey { case id, name, tagline, provider, allowed, minimumPlan, capabilities, aspectRatios, resolutions }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: Keys.self)
        id = try values.decode(String.self, forKey: .id)
        name = try values.decode(String.self, forKey: .name)
        tagline = try values.decodeIfPresent(String.self, forKey: .tagline)
        provider = try values.decodeIfPresent(ImageCompany.self, forKey: .provider)
        allowed = try values.decodeIfPresent(Bool.self, forKey: .allowed) ?? false
        minimumPlan = try values.decodeIfPresent(String.self, forKey: .minimumPlan)
        let abilities = try values.decodeIfPresent(Abilities.self, forKey: .capabilities)
        canEdit = abilities?.edit ?? false
        canMarkBox = canEdit && abilities?.regionBox ?? false
        canMarkPoint = canEdit && abilities?.regionPoint ?? false
        maxInputImages = abilities?.imageToImage == true || canEdit ? max(0, abilities?.maxInputImages ?? 1) : 0
        aspects = try values.decodeIfPresent([String].self, forKey: .aspectRatios)?.compactMap(ImageAspect.init) ?? []
        resolutions = try values.decodeIfPresent([Resolution].self, forKey: .resolutions) ?? []
    }

    /// "5.0 Pro" where space is short.
    var shortName: String { name.replacingOccurrences(of: "Seedream ", with: "") }
}

/// A marked place on an image, in thousandths of its sides from the top left.
enum ImageRegion: Codable, Equatable, Sendable {
    case box(x1: Int, y1: Int, x2: Int, y2: Int)
    case point(x: Int, y: Int)

    private enum Keys: String, CodingKey { case type, x1, y1, x2, y2, x, y }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: Keys.self)
        func number(_ key: Keys) throws -> Int { try values.decode(Int.self, forKey: key) }
        self = try values.decode(String.self, forKey: .type) == "point" ? .point(x: number(.x), y: number(.y))
            : .box(x1: number(.x1), y1: number(.y1), x2: number(.x2), y2: number(.y2))
    }
    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: Keys.self)
        switch self {
        case .box(let x1, let y1, let x2, let y2):
            try values.encode("box", forKey: .type)
            try values.encode(x1, forKey: .x1); try values.encode(y1, forKey: .y1); try values.encode(x2, forKey: .x2); try values.encode(y2, forKey: .y2)
        case .point(let x, let y):
            try values.encode("point", forKey: .type); try values.encode(x, forKey: .x); try values.encode(y, forKey: .y)
        }
    }

    static func thousandth(_ value: Double) -> Int { value.isFinite ? min(999, max(0, Int((value * 1000).rounded()))) : 0 }
}

struct ImageInput: Codable, Equatable, Sendable {
    enum Role: String, Codable, Sendable { case base, reference }
    let imageId: String
    let role: Role
    var regions: [ImageRegion]?
}

/// An image the server keeps. It is fetched with the session, never by a public address.
struct RemoteImage: Codable, Equatable, Identifiable, Sendable {
    let id: String
    var width: Int?
    var height: Int?
    var mimeType: String?
    var aiGenerated: Bool?
    /// The file carries Covey's own readable mark. Older pictures only have the provider's faint one.
    var visibleLabel: Bool?
    var jobId: String?
    var conversationId: String?
    /// Synced id of the message that shows it.
    var messageId: String?
    /// The image this one was edited from.
    var parentId: String?
    var rootId: String?
    var depth: Int?
    var prompt: String?
    var model: String?
    var createdAt: Double?
    var deleted: Bool?

    var aspect: ImageAspect? {
        guard let width, let height, width > 0, height > 0 else { return nil }
        return ImageAspect(width: width, height: height)
    }
}

/// Whether pictures leave the app with a readable "made by AI" mark, and what is agreed to when they do not.
struct ImageWatermark: Decodable, Equatable, Sendable {
    /// Shown word for word: the server keeps which version, in which language, was agreed to.
    struct Notice: Decodable, Equatable, Identifiable, Sendable {
        let version: String; let language: String; let title: String; let body: String
        var id: String { version + language }
    }
    let visible: Bool
    let notice: Notice
}

struct ImageJob: Decodable, Equatable, Sendable {
    struct Failure: Codable, Equatable, Sendable { var code: String; var detail: String?; var retryable: Bool? }
    struct Queue: Decodable, Equatable, Sendable { var ahead: Int? }
    struct Tool: Codable, Equatable, Sendable { var callId: String?; var result: String? }
    let id: String
    /// Kept as text, so a state added later does not break this version.
    let state: String
    let seq: Int
    var kind: String?
    var model: String?
    var prompt: String?
    var inputs: [ImageInput]?
    var expectedSize: ImageAspect?
    var queue: Queue?
    var cancellable: Bool?
    var refundOnCancel: Bool?
    /// After the end: "charged", "refunded" or "none".
    var allowance: String?
    var images: [RemoteImage]?
    var error: Failure?
    var tool: Tool?
}

struct ImageJobRequest: Codable, Equatable, Sendable {
    /// A call from the chat model, passed on untouched. It stands in for prompt, inputs and shape.
    struct ToolCall: Codable, Equatable, Sendable { let callId: String; let arguments: String }
    var model: String?
    var prompt: String?
    var inputs: [ImageInput]?
    var aspectRatio: String?
    var resolution: String?
    var conversationId: String?
    var messageId: String?
    var tool: ToolCall?

    var base: ImageInput? { inputs?.first { $0.role == .base } }
}

enum ImageVariant: String, Sendable { case thumb, preview, original }

enum ImageJobEvent: Sendable, Equatable {
    case job(ImageJob)
    case preview(sequence: Int, data: Data)
}

/// `/tochat/images/v1` of the Covey service.
struct ImageService: Sendable {
    let client: HTTPClient
    let origin: URL
    let token: String

    private struct Jobs: Decodable { let jobs: [ImageJob] }
    private struct Images: Decodable { let images: [RemoteImage]; var nextCursor: String? }

    static let maximumDownload = 40 * 1024 * 1024

    /// With the answer as it came, to be kept for the next visit.
    func capabilities() async throws -> (ImageCapabilities, Data) {
        let (data, response) = try await client.response(at: url("capabilities"), token: token, headers: headers, timeout: 20)
        guard response.statusCode == 200 else { throw Self.failure(response, data) }
        return (try JSONDecoder().decode(ImageCapabilities.self, from: data), data)
    }
    /// Nil when nothing has changed since `etag`.
    func templates(etag: String?) async throws -> (catalog: ImageTemplateCatalog, etag: String?)? {
        let (data, response) = try await client.response(at: url("templates"), token: token, headers: headers.merging(etag.map { ["If-None-Match": $0] } ?? [:]) { $1 })
        if response.statusCode == 304 { return nil }
        guard response.statusCode == 200 else { throw Self.failure(response, data) }
        return (try JSONDecoder().decode(ImageTemplateCatalog.self, from: data), response.value(forHTTPHeaderField: "ETag"))
    }

    /// A sample is a public file, so the session stays out of the request.
    static func sample(_ address: String, client: HTTPClient) async throws -> Data {
        let (data, response) = try await client.response(at: try HTTPClient.httpsURL(address), maxBytes: 5 * 1024 * 1024)
        guard response.statusCode == 200, ImageFileCache.isPicture(data) else { throw ChatError.malformedResponse("") }
        return data
    }

    func job(_ id: String) async throws -> ImageJob { try await json("jobs/" + id) }
    func activeJobs() async throws -> [ImageJob] { (try await json("jobs", query: ["active": "1"]) as Jobs).jobs }
    func history(of image: String) async throws -> [RemoteImage] { (try await json("images/\(image)/history") as Images).images }

    /// Every picture made in a conversation, on any device, newest first, and whether that is all of them.
    func images(in conversation: String) async throws -> (images: [RemoteImage], complete: Bool) {
        var all: [RemoteImage] = [], cursor: String?
        for _ in 0..<5 {
            var query = ["conversationId": conversation, "kind": "generated", "limit": "100"]
            query["cursor"] = cursor
            let page: Images = try await json("images", query: query)
            all += page.images
            guard let next = page.nextCursor, !next.isEmpty else { return (all, true) }
            cursor = next
        }
        return (all, false)
    }

    func create(_ request: ImageJobRequest, key: String) async throws -> ImageJob {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return try await json("jobs", method: "POST", body: encoder.encode(request), headers: ["Idempotency-Key": key])
    }
    func cancel(_ id: String) async throws -> ImageJob { try await json("jobs/\(id)/cancel", method: "POST", body: Data("{}".utf8)) }
    func retry(_ id: String, model: String?, key: String) async throws -> ImageJob {
        try await json("jobs/\(id)/retry", method: "POST", body: JSONEncoder().encode(model.map { ["model": $0] } ?? [:]), headers: ["Idempotency-Key": key])
    }

    func upload(_ data: Data, type: String, conversation: String?, message: String?) async throws -> RemoteImage {
        var query: [String: String] = [:]
        query["conversationId"] = conversation; query["messageId"] = message
        return try await json("uploads", query: query, method: "POST", body: data, contentType: type, timeout: 120)
    }

    func content(_ image: String, _ variant: ImageVariant) async throws -> Data {
        let (data, response) = try await client.response(at: url("images/\(image)/content", ["variant": variant.rawValue]), token: token,
                                                         headers: headers, maxBytes: Self.maximumDownload, timeout: 60)
        guard response.statusCode == 200 else { throw Self.failure(response, data) }
        guard !data.isEmpty, response.value(forHTTPHeaderField: "Content-Type")?.lowercased().hasPrefix("image/") == true else {
            throw ChatError.malformedResponse(L10n.text("无法读取生成的图片。"))
        }
        return data
    }

    /// The file to save, share or copy, with or without the mark as the account chose; the server decides.
    /// Its bytes are passed on unchanged, because they also carry the hidden mark.
    func download(_ image: String) async throws -> (data: Data, marked: Bool) {
        let (data, response) = try await client.response(at: url("images/\(image)/download"), token: token, headers: headers,
                                                         maxBytes: Self.maximumDownload, timeout: 60)
        // A server from before this setting. If the picture itself is gone, the next request says so.
        if response.statusCode == 404 { return (try await content(image, .original), true) }
        guard response.statusCode == 200 else { throw Self.failure(response, data) }
        guard !data.isEmpty, response.value(forHTTPHeaderField: "Content-Type")?.lowercased().hasPrefix("image/") == true else {
            throw ChatError.malformedResponse(L10n.text("无法读取生成的图片。"))
        }
        return (data, response.value(forHTTPHeaderField: "x-covey-visible-label") != "0")
    }

    /// Nil when this server does not offer the choice.
    func watermark() async throws -> ImageWatermark? {
        do { return try await json("watermark", headers: Self.managesWatermark) }
        catch let error as ChatError { if case .http(404, _, _) = error { return nil }; throw error }
    }
    func showWatermark() async throws -> ImageWatermark { try await json("watermark", method: "PUT", body: Data(#"{"visible":true}"#.utf8), headers: Self.managesWatermark) }
    /// Names the exact text the person agreed to.
    func hideWatermark(agreeingTo notice: ImageWatermark.Notice) async throws -> ImageWatermark {
        struct Body: Encodable { let visible = false; let noticeVersion: String; let noticeLanguage: String }
        return try await json("watermark", method: "PUT", body: JSONEncoder().encode(Body(noticeVersion: notice.version, noticeLanguage: notice.language)),
                              headers: Self.managesWatermark)
    }
    /// The service offers the choice on iOS only to a version that says it has the setting, the one App Review saw.
    private static let managesWatermark = ["x-covey-image-watermark": "1"]

    struct Link: Codable, Equatable, Sendable { let imageId: String; let messageId: String }
    /// Lets a copied conversation show and use the pictures copied with it. Repeating it is safe.
    func link(_ links: [Link], to conversation: String) async throws {
        struct Body: Encodable { let conversationId: String; let images: [Link] }
        for start in stride(from: 0, to: links.count, by: 200) {
            let body = try JSONEncoder().encode(Body(conversationId: conversation, images: Array(links[start..<min(start + 200, links.count)])))
            let (data, response) = try await client.response(at: url("images/links"), method: "POST", token: token, body: body, headers: headers)
            guard (200..<300).contains(response.statusCode) else { throw Self.failure(response, data) }
        }
    }

    /// Repeating it is safe; an image that is already gone counts as deleted.
    func delete(_ image: String) async throws { try await remove("images/" + image) }
    func deleteAll(in conversation: String) async throws { try await remove("images", query: ["conversationId": conversation]) }

    private func remove(_ path: String, query: [String: String] = [:]) async throws {
        let (data, response) = try await client.response(at: url(path, query), method: "DELETE", token: token, headers: headers)
        guard (200..<300).contains(response.statusCode) || response.statusCode == 404 else { throw Self.failure(response, data) }
    }

    /// Whole snapshots, so a dropped connection is simply opened again. Ends when the server closes it.
    /// Forty-five seconds without a byte, pings included, count as a lost connection.
    func events(_ id: String) -> AsyncThrowingStream<ImageJobEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    let (bytes, response) = try await client.bytes(at: url("jobs/\(id)/events"), token: token,
                        headers: headers.merging(["Accept": "text/event-stream"]) { $1 }, timeout: 45)
                    defer { bytes.task.cancel() }
                    guard response.statusCode == 200 else {
                        var body = Data()
                        for try await byte in bytes.prefix(16_384) { body.append(byte) }
                        throw Self.failure(response, body)
                    }
                    var parser = SSEParser(maxEventBytes: 24 * 1024 * 1024), buffer = Data()
                    for try await byte in bytes {
                        buffer.append(byte)
                        guard byte == 10 || buffer.count >= 65_536 else { continue }
                        for payload in try parser.feed(buffer) { if let event = Self.event(payload) { continuation.yield(event) } }
                        buffer.removeAll(keepingCapacity: true)
                    }
                    for payload in try parser.feed(buffer) + parser.finish() { if let event = Self.event(payload) { continuation.yield(event) } }
                    continuation.finish()
                } catch { continuation.finish(throwing: error) }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// The two payloads tell themselves apart, so the event's name is not needed.
    static func event(_ payload: String) -> ImageJobEvent? {
        struct Preview: Decodable { let jobId: String; let seq: Int; let data: String }
        let data = Data(payload.utf8), decoder = JSONDecoder()
        if let job = try? decoder.decode(ImageJob.self, from: data) { return .job(job) }
        guard let preview = try? decoder.decode(Preview.self, from: data), let bytes = Data(base64Encoded: preview.data) else { return nil }
        return .preview(sequence: preview.seq, data: bytes)
    }

    private var headers: [String: String] {
        ["Accept-Language": L10n.language.localeIdentifier.replacingOccurrences(of: "_", with: "-")]
    }

    private func url(_ path: String, _ query: [String: String] = [:]) -> URL {
        let url = origin.appending(path: "tochat/images/v1/" + path)
        return query.isEmpty ? url : url.appending(queryItems: query.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) })
    }

    private func json<T: Decodable>(_ path: String, query: [String: String] = [:], method: String = "GET", body: Data? = nil,
                                    contentType: String = "application/json", headers extra: [String: String] = [:], timeout: TimeInterval = 30) async throws -> T {
        let (data, response) = try await client.response(at: url(path, query), method: method, token: token, body: body, contentType: contentType,
                                                         headers: headers.merging(extra) { $1 }, timeout: timeout)
        guard (200..<300).contains(response.statusCode) else { throw Self.failure(response, data) }
        do { return try JSONDecoder().decode(T.self, from: data) }
        catch { throw ChatError.malformedResponse(L10n.text("服务数据格式不受支持，请检查服务版本或模型配置。")) }
    }

    private static func failure(_ response: HTTPURLResponse, _ data: Data) -> Error {
        struct Body: Decodable { var code: String?; var detail: String?; var toolResult: String? }
        let body = try? JSONDecoder().decode(Body.self, from: data)
        let error = ChatError.http(response.statusCode, body?.code, String((body?.detail ?? "").prefix(500)))
        return body?.toolResult.map { ImageToolRefusal(result: $0, reason: error) } ?? error
    }
}

/// The server made no job from a chat model's call, and says what to tell the model.
struct ImageToolRefusal: Error {
    let result: String
    let reason: ChatError
}
