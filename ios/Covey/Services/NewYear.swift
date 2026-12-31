import Foundation

/// The turn of 2026 to 2027: a countdown on 31 December and one greeting until 3 January, both
/// by the person's own local time. Afterwards nothing here asks, counts or shows anything.
enum NewYear {
    enum Phase: Equatable { case waiting, countdown(left: Int), greeting, over }

    static func day(_ year: Int, _ month: Int, _ day: Int, in zone: TimeZone) -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar.date(from: DateComponents(year: year, month: month, day: day))!
    }

    static func phase(at now: Date, in zone: TimeZone = .current) -> Phase {
        let midnight = day(2027, 1, 1, in: zone)
        if now < day(2026, 12, 31, in: zone) { return .waiting }
        if now < midnight { return .countdown(left: Int(midnight.timeIntervalSince(now).rounded(.up))) }
        return now < day(2027, 1, 4, in: zone) ? .greeting : .over
    }

    /// 7:05:09, and 05:09 in the last hour. Read from left to right in every language.
    static func text(_ left: Int) -> String {
        let hours = left / 3600, rest = String(format: "%02d:%02d", left / 60 % 60, left % 60)
        return hours > 0 ? "\(hours):" + rest : rest
    }

    /// The service's time, for a phone with a wrong clock, and its switch.
    struct Answer: Decodable, Sendable { let now: Double; let newYear2027: Bool }

    static func ask(serviceBases: [String], client: HTTPClient) async -> (offset: TimeInterval, isOn: Bool)? {
        for base in serviceBases {
            guard let service = try? CoveyServiceEdition.serviceBaseURL(base) else { continue }
            let address = service.appending(path: "mobile/content").appending(queryItems: [URLQueryItem(name: "platform", value: "season")])
            let sent = Date()
            guard let (data, response) = try? await client.response(at: address, maxBytes: 4000, rejectRedirects: true, timeout: 4),
                  response.statusCode == 200, let answer = try? JSONDecoder().decode(Answer.self, from: data) else { continue }
            let took = Date().timeIntervalSince(sent)
            let difference = answer.now / 1000 - sent.timeIntervalSince1970 - took / 2
            // A clock that is right keeps its own seconds, so that both agree to the eye.
            return (abs(difference) < 1.5 + took / 2 ? 0 : difference, answer.newYear2027)
        }
        return nil
    }
}
