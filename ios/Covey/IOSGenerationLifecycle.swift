import ActivityKit
import Foundation
import UIKit
import UserNotifications

/// A reply in progress while the app goes to the background. iOS gives an app about half a minute there. A reply
/// from an official model is written to the end by the service and read on when the app is back; a reply from the
/// person's own model service ends when that time runs out, with what has arrived kept.
@MainActor
final class IOSGenerationLifecycle: GenerationLifecycle {
    private var current: UUID?
    private var context: GenerationContext?
    private var suspending: (@MainActor () -> Void)?
    private var grace = UIBackgroundTaskIdentifier.invalid
    private var observer: NSObjectProtocol?
    /// The background time ran out during this reply.
    private var expired = false

    init() {
        RetiredReplyActivity.endAll()
        // Left and came back during one reply: the next time in the background gets its own half minute.
        observer = NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in
                guard let self, let id = self.current, self.grace == .invalid else { return }
                self.beginGracePeriod(id: id)
            }
        }
    }

    func begin(id: UUID, context: GenerationContext, suspending: @escaping @MainActor () -> Void) {
        if let current { finish(id: current, outcome: .failed, title: "", text: "") }
        current = id; self.context = context; self.suspending = suspending; expired = false
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [ReplyNotice.identifier(for: context.conversationID)])
        if UIApplication.shared.applicationState == .active {
            // A notification says the answer is ready, so this is when to ask. The system asks once.
            Task { await PushNotifications.shared.requestAuthorizationIfUndecided() }
        }
        beginGracePeriod(id: id)
    }

    private func beginGracePeriod(id: UUID) {
        grace = UIApplication.shared.beginBackgroundTask(withName: "Covey response") { [weak self] in
            Task { @MainActor in
                guard let self, self.current == id, self.grace != .invalid else { return }
                // The owner closes what it has open; the time is handed back whatever it does.
                self.expired = true
                self.suspending?()
                self.endGracePeriod()
            }
        }
    }

    private func endGracePeriod() {
        guard grace != .invalid else { return }
        let task = grace
        grace = .invalid
        UIApplication.shared.endBackgroundTask(task)
    }

    func finish(id: UUID, outcome: GenerationOutcome, title: String, text: String) {
        guard current == id else { return }
        let state = UIApplication.shared.applicationState
        let title = title.isEmpty ? context?.title ?? "" : title
        // Ended by the system, not by the person: they are told.
        let outcome = expired && outcome == .stopped ? GenerationOutcome.failed : outcome
        // Before the background time is handed back below.
        if let conversation = context?.conversationID,
           let notice = ReplyNotice.notification(outcome: outcome, inBackground: state == .background, title: title, text: text) {
            notify(notice, conversation: conversation)
        }
        endGracePeriod()
        current = nil; context = nil; suspending = nil
    }

    private func notify(_ notice: ReplyNotice.Notification, conversation: UUID) {
        let content = UNMutableNotificationContent()
        content.title = notice.title; content.body = notice.body; content.sound = .default
        content.userInfo = ["link": "cognitic-tora://conversation/" + conversation.uuidString]
        // Without permission the system drops this silently.
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: ReplyNotice.identifier(for: conversation), content: content, trigger: nil))
    }

    func updateHistory(_ rows: [ConversationSummary], owner: String?) {
        SystemSearchIndexer.shared.update(rows, owner: owner)
    }
}

/// Versions up to 1.1.3 showed each reply in the Dynamic Island and on the Lock Screen. One that was still up
/// when the app was updated stays there until it is ended, so it is ended at launch.
private enum RetiredReplyActivity {
    /// The system finds the old activities by this type's name; nothing in them is read.
    struct CoveyReplyActivityAttributes: ActivityAttributes {
        struct ContentState: Codable, Hashable {}
    }

    static func endAll() {
        UserDefaults.standard.removeObject(forKey: "chat.liveActivity")
        for activity in Activity<CoveyReplyActivityAttributes>.activities {
            Task { await activity.end(nil, dismissalPolicy: .immediate) }
        }
    }
}
