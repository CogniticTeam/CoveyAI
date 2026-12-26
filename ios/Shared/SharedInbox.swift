import Foundation

/// Hand-off between the share extension and the app, through the shared App Group container.
/// The extension writes one folder per share (a manifest plus copied files); the app puts it into
/// the composer and then deletes the folder. Nothing is sent until the person taps Send.
struct SharedInboxItem: Codable, Equatable, Sendable {
    struct File: Codable, Equatable, Sendable {
        /// File name inside the item's folder.
        let storedName: String
        /// Name shown to the person.
        let displayName: String
    }

    static let currentVersion = 1

    var version = SharedInboxItem.currentVersion
    let id: UUID
    let createdAt: Date
    var prompt: String
    var texts: [String]
    var urls: [String]
    var files: [File]
    /// Page titles by address, when the other app gave one.
    var linkTitles: [String: String]? = nil

    /// The composer text: the person's request first, then what was shared.
    var draftText: String {
        let prompt = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        var shared: [String] = []
        for text in texts {
            let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if !value.isEmpty, !shared.contains(value) { shared.append(value) }
        }
        for url in urls where !shared.contains(where: { $0.contains(url) }) {
            if let title = linkTitles?[url], !title.isEmpty, !shared.contains(where: { $0.contains(title) }) { shared.append(title + "\n" + url) }
            else { shared.append(url) }
        }
        let body = shared.joined(separator: "\n\n")
        if prompt.isEmpty { return body }
        return body.isEmpty ? prompt : prompt + "\n\n" + body
    }
}

enum SharedInbox {
    static let appGroup = "group.com.cogniticteam.tora"
    /// Pictures are made smaller when the app adds them, so the original may be larger than the plan's file size.
    static let maximumImageBytes = 30 * 1024 * 1024
    static let maximumTextCharacters = 32_000
    /// Shares the person never opened in the app are dropped after a day.
    static let lifetime: TimeInterval = 86_400
    /// A folder without a manifest may belong to a share sheet that is still open.
    static let unfinishedLifetime: TimeInterval = 3_600
    /// Documents the app can read with at least one model; the chosen model decides in the app.
    static let documentExtensions: Set<String> = ["pdf", "txt", "md", "markdown", "csv", "json",
                                                  "docx", "xlsx", "doc", "xls", "ppt", "pptx", "epub", "mobi"]

    /// What the share sheet needs to know about the app. No account details and no credentials.
    struct Status: Codable, Equatable, Sendable {
        var signedIn: Bool
        var maximumFiles: Int
        var maximumFileBytes: Int
    }

    static func status(root: URL) -> Status? {
        (try? Data(contentsOf: statusURL(root))).flatMap { try? JSONDecoder().decode(Status.self, from: $0) }
    }

    static func save(_ status: Status, root: URL) {
        guard self.status(root: root) != status, let data = try? JSONEncoder().encode(status) else { return }
        try? FileManager.default.createDirectory(at: root.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: statusURL(root), options: .atomic)
    }

    private static func statusURL(_ root: URL) -> URL { root.deletingLastPathComponent().appendingPathComponent("SharedInboxStatus.json") }

    static var defaultRoot: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)?
            .appendingPathComponent("SharedInbox", isDirectory: true)
    }

    static func folder(for id: UUID, root: URL) -> URL {
        root.appendingPathComponent(id.uuidString, isDirectory: true)
    }

    /// Makes the folder for a new share: readable only while the device is unlocked, and never backed up.
    static func prepare(_ id: UUID, root: URL) throws -> URL {
        let folder = folder(for: id, root: root)
        #if os(iOS)
        let attributes: [FileAttributeKey: Any] = [.protectionKey: FileProtectionType.complete]
        #else
        let attributes: [FileAttributeKey: Any] = [:]
        #endif
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: attributes)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var base = root
        try? base.setResourceValues(values)
        return folder
    }

    static func write(_ item: SharedInboxItem, root: URL) throws {
        let folder = try prepare(item.id, root: root)
        let data = try JSONEncoder().encode(item)
        try data.write(to: folder.appendingPathComponent("manifest.json"), options: [.atomic, .completeFileProtection])
    }

    static func read(_ id: UUID, root: URL) -> SharedInboxItem? {
        let url = folder(for: id, root: root).appendingPathComponent("manifest.json")
        guard let data = try? Data(contentsOf: url),
              let item = try? JSONDecoder().decode(SharedInboxItem.self, from: data),
              item.id == id, item.version == SharedInboxItem.currentVersion else { return nil }
        return item
    }

    /// Unexpired shares, oldest first. Expired folders and those left unfinished are removed.
    static func pending(root: URL, now: Date = Date()) -> [SharedInboxItem] {
        let folders = (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: [.creationDateKey])) ?? []
        var items: [SharedInboxItem] = []
        for folder in folders {
            if !FileManager.default.fileExists(atPath: folder.appendingPathComponent("manifest.json").path),
               let created = try? folder.resourceValues(forKeys: [.creationDateKey]).creationDate,
               now.timeIntervalSince(created) < unfinishedLifetime { continue }
            guard let id = UUID(uuidString: folder.lastPathComponent), let item = read(id, root: root),
                  now.timeIntervalSince(item.createdAt) < lifetime, item.createdAt <= now.addingTimeInterval(60) else {
                try? FileManager.default.removeItem(at: folder)
                continue
            }
            items.append(item)
        }
        return items.sorted { $0.createdAt < $1.createdAt }
    }

    /// A stored file of the item, only if it really lies inside the item's folder.
    static func fileURL(_ file: SharedInboxItem.File, of item: SharedInboxItem, root: URL) -> URL? {
        let folder = folder(for: item.id, root: root).standardizedFileURL
        let url = folder.appendingPathComponent(file.storedName).standardizedFileURL
        guard url.deletingLastPathComponent() == folder, !file.storedName.contains("/"),
              FileManager.default.fileExists(atPath: url.path) else { return nil }
        return url
    }

    static func remove(_ id: UUID, root: URL) {
        try? FileManager.default.removeItem(at: folder(for: id, root: root))
    }

    /// The "continue in Covey" notification the extension posts for a share.
    static func notificationIdentifier(for id: UUID) -> String { "tora-share-" + id.uuidString }

    /// `cognitic-tora://share/<id>`
    static func link(for id: UUID) -> URL { URL(string: "cognitic-tora://share/" + id.uuidString)! }

    static func id(from url: URL) -> UUID? {
        guard url.scheme == "cognitic-tora", url.host == "share", url.query == nil, url.fragment == nil else { return nil }
        let parts = url.path.split(separator: "/")
        guard parts.count == 1 else { return nil }
        return UUID(uuidString: String(parts[0]))
    }
}
