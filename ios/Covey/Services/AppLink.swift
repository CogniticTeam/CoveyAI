import Foundation

enum AppLink {
    private static let websiteOrigin = URL(string: "https://cogniticteam.com")!
    private static let iPhoneDuoPath = "/event/iphone-duo"

    static func opensIPhoneDuoEvent(_ url: URL) -> Bool {
        if url.absoluteString == "cognitic-tora://event/iphone-duo" {
            return true
        }
        return HTTPClient.sameOrigin(websiteOrigin, url) && url.path(percentEncoded: true) == iPhoneDuoPath
    }

    /// `cognitic-tora://conversation/<id>`, used by the finished-reply notification to open its conversation.
    static func conversation(_ url: URL) -> UUID? {
        guard url.scheme == "cognitic-tora", url.host == "conversation", url.query == nil, url.fragment == nil else { return nil }
        let parts = url.path.split(separator: "/")
        guard parts.count == 1 else { return nil }
        return UUID(uuidString: String(parts[0]))
    }

    /// `cognitic-tora://desktop-tasks`: still sent by Covey for desktop when a task ends there. Tasks are not
    /// shown on the iPhone, so the notification opens the home page.
    static func opensHome(_ url: URL) -> Bool {
        url.absoluteString == "cognitic-tora://desktop-tasks"
    }

    /// The App Store in-app event deep link that opens the subscription plans.
    static func opensSubscription(_ url: URL) -> Bool {
        url.absoluteString == "cognitic-tora://event/subscription"
    }
}
