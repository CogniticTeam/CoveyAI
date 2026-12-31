import Foundation

/// A dotted app version such as 1.1 or 1.2.3. Missing parts count as 0, so 1.1 == 1.1.0.
struct AppVersion: Comparable, CustomStringConvertible, Sendable {
    let parts: [Int]

    init?(_ raw: String?) {
        guard let raw else { return nil }
        let pieces = raw.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: ".", omittingEmptySubsequences: false)
        guard (1...4).contains(pieces.count) else { return nil }
        var parts: [Int] = []
        for piece in pieces {
            guard (1...4).contains(piece.count), piece.utf8.allSatisfy({ (48...57).contains($0) }), let value = Int(piece) else { return nil }
            parts.append(value)
        }
        self.parts = parts
    }

    var description: String { parts.map(String.init).joined(separator: ".") }

    private func part(_ index: Int) -> Int { index < parts.count ? parts[index] : 0 }

    static func < (lhs: AppVersion, rhs: AppVersion) -> Bool {
        for index in 0..<max(lhs.parts.count, rhs.parts.count) where lhs.part(index) != rhs.part(index) {
            return lhs.part(index) < rhs.part(index)
        }
        return false
    }

    static func == (lhs: AppVersion, rhs: AppVersion) -> Bool { !(lhs < rhs) && !(rhs < lhs) }
}

/// The version currently live on the App Store (iTunes lookup).
struct AppStoreRelease: Equatable, Codable, Sendable {
    let version: String
    let trackID: Int
    /// The oldest iOS it runs on, when the store says so.
    var minimumSystem: String?
}

/// A newer version that this device can install now. It is only ever announced: from 1.1.6 on nothing forces an update.
/// (Versions up to 1.1.5 carry their own full-screen page and the server rule for it, and keep both.)
struct AppUpdate: Equatable, Sendable {
    static let appStoreID = 6835101484

    let version: String
    let storeURL: URL

    /// Nil when the installed version is current, or when the new one cannot be installed here.
    init?(installed: String?, system: String, release: AppStoreRelease?) {
        guard let release, let current = AppVersion(installed), let live = AppVersion(release.version), current < live else { return nil }
        if let needed = AppVersion(release.minimumSystem), let running = AppVersion(system), running < needed { return nil }
        version = release.version
        storeURL = URL(string: "itms-apps://apps.apple.com/app/id\(release.trackID)")!
    }
}

/// Asks the App Store itself, so a version is never announced before people can get it.
struct AppUpdateChecker: Sendable {
    typealias Fetch = @Sendable (URLRequest) async throws -> (Data, URLResponse)

    var bundleID: String
    var region: String?
    var fetch: Fetch

    init(bundleID: String = Bundle.main.bundleIdentifier ?? "com.cogniticteam.tora",
         region: String? = Locale.current.region?.identifier, fetch: Fetch? = nil) {
        self.bundleID = bundleID
        self.region = region
        self.fetch = fetch ?? Self.defaultFetch
    }

    /// The App Store's live version, in the person's region first, then the US store. Nil when it could not be read.
    func latestRelease() async -> AppStoreRelease? {
        struct Lookup: Decodable {
            struct Result: Decodable { let version: String?; let trackId: Int?; let bundleId: String?; let minimumOsVersion: String? }
            let results: [Result]
        }
        var countries: [String?] = []
        if let region, region.utf8.count == 2 { countries.append(region.lowercased()) }
        if !countries.contains("us") { countries.append(nil) }
        for country in countries {
            var components = URLComponents(string: "https://itunes.apple.com/lookup")!
            components.queryItems = [URLQueryItem(name: "bundleId", value: bundleID)] + (country.map { [URLQueryItem(name: "country", value: $0)] } ?? [])
            guard let url = components.url, let lookup = try? await decode(Lookup.self, from: url) else { continue }
            if let match = lookup.results.first(where: { $0.bundleId == nil || $0.bundleId == bundleID }),
               let version = match.version, AppVersion(version) != nil {
                return AppStoreRelease(version: version, trackID: match.trackId ?? AppUpdate.appStoreID,
                                       minimumSystem: match.minimumOsVersion)
            }
        }
        return nil
    }

    private func decode<T: Decodable>(_ type: T.Type, from url: URL) async throws -> T {
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        let (data, response) = try await fetch(request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode), data.count <= 512 * 1024 else {
            throw URLError(.badServerResponse)
        }
        return try JSONDecoder().decode(T.self, from: data)
    }

    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 8
        configuration.timeoutIntervalForResource = 15
        configuration.waitsForConnectivity = false
        return URLSession(configuration: configuration)
    }()

    private static let defaultFetch: Fetch = { request in try await session.data(for: request) }
}
