import SwiftUI
import UIKit
import UserNotifications

/// Remote notifications: permission, the APNs device token, and where a tapped notification leads.
@MainActor
final class PushNotifications: ObservableObject {
    static let shared = PushNotifications()

    @Published private(set) var status: UNAuthorizationStatus = .notDetermined
    @Published private(set) var token: String?

    var isAllowed: Bool { [.authorized, .provisional, .ephemeral].contains(status) }

    /// What to send with the device registration: the token while allowed, "" to stop pushes once
    /// the person turns notifications off, nil while nothing is known yet.
    var registrationToken: String? {
        switch status {
        case .denied: ""
        case .notDetermined: nil
        default: token
        }
    }

    /// Store and TestFlight builds use production APNs; builds signed for development use the sandbox.
    static let environment: String = {
        guard let path = Bundle.main.path(forResource: "embedded", ofType: "mobileprovision"),
              let data = FileManager.default.contents(atPath: path),
              let text = String(data: data, encoding: .isoLatin1),
              let start = text.range(of: "<plist"), let end = text.range(of: "</plist>"),
              let plist = try? PropertyListSerialization.propertyList(from: Data(text[start.lowerBound..<end.upperBound].utf8), format: nil) as? [String: Any],
              let entitlements = plist["Entitlements"] as? [String: Any],
              let value = entitlements["aps-environment"] as? String else { return "production" }
        return value == "development" ? "development" : "production"
    }()

    func refresh() async {
        status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        if isAllowed { UIApplication.shared.registerForRemoteNotifications() }
    }

    /// Asks once; afterwards only Settings can change the answer.
    func requestAuthorization() async {
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
        await refresh()
    }

    /// Asks only a person who has never been asked; a refusal is final here.
    func requestAuthorizationIfUndecided() async {
        await refresh()
        if status == .notDetermined { await requestAuthorization() }
    }

    func receive(deviceToken: Data) {
        token = deviceToken.map { String(format: "%02x", $0) }.joined()
    }

    /// Only Covey's own links are opened from a notification.
    static func link(from content: UNNotificationContent) -> URL? {
        let candidates = [content.userInfo["link"] as? String, content.targetContentIdentifier]
        return candidates.compactMap { $0.flatMap(URL.init(string:)) }.first { $0.scheme == "cognitic-tora" }
    }
}

final class CoveyAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        Task { await PushNotifications.shared.refresh() }
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Task { @MainActor in PushNotifications.shared.receive(deviceToken: deviceToken) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        // Without a token Covey simply receives no remote notifications; local ones still work.
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              let url = PushNotifications.link(from: response.notification.request.content) else { return }
        // Routed through the app's own URL handling, like any other Covey link.
        await MainActor.run { UIApplication.shared.open(url) }
    }
}

/// "通知" in Settings: shows whether Covey may notify; a tap asks for permission, or opens the system's page once that is decided.
struct NotificationSettingsRow: View {
    @ObservedObject private var push = PushNotifications.shared
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Button {
            CoveyHaptics.tap()
            if push.status == .notDetermined {
                Task { await push.requestAuthorization() }
            } else if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                openURL(url)
            }
        } label: {
            SettingsRow(icon: "bell.badge", title: L10n.text("通知"), value: statusText)
        }
        .accessibilityIdentifier("settings-notifications")
        .task { await push.refresh() }
        .onChange(of: scenePhase) { _, phase in if phase == .active { Task { await push.refresh() } } }
    }

    private var statusText: String {
        switch push.status {
        case .notDetermined: L10n.text("未设置")
        case .denied: L10n.text("已关闭")
        default: L10n.text("已开启")
        }
    }
}
