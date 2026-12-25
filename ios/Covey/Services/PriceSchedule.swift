import Foundation

/// Peak and off-peak hours of an official model, as the server sends them with the model list.
/// Relative use only: the app never shows Credits amounts.
struct PriceSchedule: Decodable, Equatable, Sendable {
    let isPeak: Bool
    let peakMultiple: Double
    let nextChangeAt: Date?
    /// The provider's clock, in minutes ahead of UTC.
    let offsetMinutes: Int
    /// Minutes after midnight on that clock.
    let windows: [ClosedRange<Int>]

    struct Now: Equatable, Sendable { let isPeak: Bool; let nextChangeAt: Date? }

    /// The list may have been read a while ago: once its next change has passed the period has swapped, and hours later nothing is certain.
    func current(at now: Date = .now) -> Now? {
        guard let next = nextChangeAt, next <= now else { return Now(isPeak: isPeak, nextChangeAt: nextChangeAt) }
        return now.timeIntervalSince(next) > 7200 ? nil : Now(isPeak: !isPeak, nextChangeAt: nil)
    }

    /// The daily windows on the reader's clock, and whether that clock is the provider's.
    func localWindows(at now: Date = .now, timeZone: TimeZone = .current) -> (hours: [String], sameClock: Bool) {
        let offset = TimeInterval(offsetMinutes * 60), day = floor((now.timeIntervalSince1970 + offset) / 86400) * 86400 - offset
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        func clock(_ minutes: Int) -> String {
            let parts = calendar.dateComponents([.hour, .minute], from: Date(timeIntervalSince1970: day + TimeInterval(minutes * 60)))
            return Self.clock((parts.hour ?? 0) * 60 + (parts.minute ?? 0))
        }
        return (windows.map { clock($0.lowerBound) + "–" + clock($0.upperBound) }, windows.allSatisfy { clock($0.lowerBound) == Self.clock($0.lowerBound) })
    }

    private static func clock(_ minutes: Int) -> String { String(format: "%02d:%02d", minutes / 60, minutes % 60) }

    private enum Keys: String, CodingKey { case period, peakMultiple, nextChangeAt, offsetMinutes, windows }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: Keys.self), period = try values.decode(String.self, forKey: .period)
        let invalid = DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Invalid price schedule"))
        guard ["peak", "offpeak"].contains(period) else { throw invalid }
        isPeak = period == "peak"
        peakMultiple = try values.decode(Double.self, forKey: .peakMultiple)
        offsetMinutes = try values.decode(Int.self, forKey: .offsetMinutes)
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        nextChangeAt = try values.decodeIfPresent(String.self, forKey: .nextChangeAt).flatMap(formatter.date)
        windows = try values.decode([[String]].self, forKey: .windows).map { pair in
            let minutes = pair.compactMap { text -> Int? in
                let parts = text.split(separator: ":").compactMap { Int($0) }
                return parts.count == 2 && (0..<24).contains(parts[0]) && (0..<60).contains(parts[1]) ? parts[0] * 60 + parts[1] : nil
            }
            guard minutes.count == 2, minutes[0] < minutes[1] else { throw invalid }
            return minutes[0]...minutes[1]
        }
        guard !windows.isEmpty, abs(offsetMinutes) <= 840, peakMultiple.isFinite else { throw invalid }
    }
}
