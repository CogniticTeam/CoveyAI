import SwiftUI
import UIKit

/// Knows whether the App Store has a newer version. Checked at launch, on every return to the foreground and, for an app
/// that stays open, every few hours. A failed check changes nothing.
@MainActor
final class AppUpdateNotice: ObservableObject {
    static let shared = AppUpdateNotice()

    @Published private(set) var update: AppUpdate?
    /// The question is on screen in one of the app's windows.
    @Published private(set) var isAsking = false
    private var lastCheck: Date?
    private var running = false
    private let defaults = UserDefaults.standard
    private static let releaseKey = "covey.appUpdate.release", askedKey = "covey.appUpdate.asked"
    private static let recheckInterval: TimeInterval = 5 * 60

    private init() {
        #if DEBUG
        if CommandLine.arguments.contains("--app-update-fixture") {
            defaults.removeObject(forKey: Self.askedKey)
            lastCheck = .distantFuture
            let found = AppUpdate(installed: "1.0", system: "26.0", release: AppStoreRelease(version: "9.9", trackID: AppUpdate.appStoreID))
            guard CommandLine.arguments.contains("--app-update-late") else { update = found; return }
            Task { try? await Task.sleep(for: .seconds(15)); update = found }
            return
        }
        #endif
        // What the last check found stays without a connection, and goes once the app is up to date.
        if let data = defaults.data(forKey: Self.releaseKey) {
            update = Self.evaluate(try? JSONDecoder().decode(AppStoreRelease.self, from: data))
        }
    }

    /// Asked about once per version; the blue dot and the sidebar go on reminding.
    var shouldAsk: Bool { update.map { defaults.string(forKey: Self.askedKey) != $0.version } ?? false }

    func check() async {
        guard !running, lastCheck.map({ Date().timeIntervalSince($0) >= Self.recheckInterval }) ?? true else { return }
        running = true
        defer { running = false }
        guard let release = await AppUpdateChecker().latestRelease() else { return }
        lastCheck = Date()
        defaults.set(try? JSONEncoder().encode(release), forKey: Self.releaseKey)
        let found = Self.evaluate(release)
        if found != update { update = found }
    }

    func ask() { if shouldAsk { isAsking = true } }

    func answer() {
        isAsking = false
        if let update { defaults.set(update.version, forKey: Self.askedKey) }
    }

    func openStore() {
        if let update { UIApplication.shared.open(update.storeURL) }
    }

    private static func evaluate(_ release: AppStoreRelease?) -> AppUpdate? {
        AppUpdate(installed: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
                  system: UIDevice.current.systemVersion, release: release)
    }
}

/// Asks once per new version, at a moment when nothing is being written, spoken, generated or answered.
private struct AppUpdateQuestion: ViewModifier {
    @ObservedObject private var notice = AppUpdateNotice.shared
    @State private var keyboardVisible = false
    @State private var asksHere = false
    let isCalm: Bool
    let isCovered: @MainActor () -> Bool

    private var ready: Bool { isCalm && notice.shouldAsk && !notice.isAsking && !keyboardVisible }

    func body(content: Content) -> some View {
        content
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in keyboardVisible = true }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { _ in keyboardVisible = false }
            .task(id: ready) {
                while ready, !Task.isCancelled {
                    do { try await Task.sleep(for: .seconds(1.5)) } catch { return }
                    // A page opened deep in the chat, such as a picture, is left alone as well.
                    guard !isCovered() else { continue }
                    notice.ask()
                    asksHere = notice.isAsking
                    return
                }
            }
            .alert(L10n.text("检测到新版本，是否更新"), isPresented: $asksHere) {
                Button(L10n.text("稍后"), role: .cancel) { notice.answer() }
                Button(L10n.text("更新")) { notice.answer(); notice.openStore() }
            }
    }
}

extension View {
    func coveyUpdateQuestion(isCalm: Bool, isCovered: @escaping @MainActor () -> Bool) -> some View {
        modifier(AppUpdateQuestion(isCalm: isCalm, isCovered: isCovered))
    }
}

struct AppUpdateDot: View {
    var body: some View { Circle().fill(.blue).frame(width: 8, height: 8).accessibilityHidden(true) }
}

/// Above the new-chat button for as long as an update is available.
struct SidebarUpdateButton: View {
    var body: some View {
        Button { AppUpdateNotice.shared.openStore() } label: {
            HStack(spacing: 10) {
                AppUpdateDot()
                Text(L10n.text("发现新版本，前往更新"))
                    .font(.subheadline.weight(.medium)).lineLimit(3).multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 18).padding(.vertical, 10)
            .frame(minHeight: 44)
            .contentShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        }
        .coveyGlass(.regular.interactive(), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .accessibilityHint("App Store")
        .accessibilityIdentifier("sidebar-update")
    }
}
