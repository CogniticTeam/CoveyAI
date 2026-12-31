import XCTest

/// A newer version in the App Store: asked about once, then a blue dot and a line in the sidebar for as long as it is there.
@MainActor
final class UpdateUITests: XCTestCase {
    private var app: XCUIApplication!
    override func setUp() { continueAfterFailure = true }

    private var alert: XCUIElement { app.alerts.firstMatch }

    private func launch(_ extra: [String] = [], language: String = "zh-Hans") {
        XCUIDevice.shared.orientation = .portrait
        app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(\(language))", "--app-update-fixture"] + extra
        app.launch()
        XCTAssertTrue(app.buttons["chat-history-toggle"].firstMatch.waitForExistence(timeout: 25))
    }

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func waitForHittable(_ element: XCUIElement, timeout: TimeInterval = 5) -> Bool {
        let end = Date(timeIntervalSinceNow: timeout)
        while Date() < end { if element.exists && element.isHittable { return true }; Thread.sleep(forTimeInterval: 0.1) }
        return false
    }

    /// Later, then the sidebar, Settings and About, the way a person would go.
    private func walk(_ name: String, _ extra: [String] = [], language: String = "zh-Hans", later: String = "稍后") {
        launch(extra, language: language)
        XCTAssertTrue(alert.waitForExistence(timeout: 10), name)
        XCTAssertEqual(alert.buttons.count, 2)
        Thread.sleep(forTimeInterval: 1) // the alert has faded in
        keep("update-alert-" + name)
        alert.buttons[later].tap()
        XCTAssertTrue(alert.waitForNonExistence(timeout: 5))
        app.buttons["chat-history-toggle"].firstMatch.tap()
        let line = app.buttons["sidebar-update"], new = app.buttons["sidebar-new-chat"]
        XCTAssertTrue(waitForHittable(line), name)
        XCTAssertLessThanOrEqual(line.frame.maxY, new.frame.minY, "above the new-chat button")
        keep("update-sidebar-" + name)
        app.buttons["sidebar-account"].tap()
        let about = app.buttons["settings-about"]
        for _ in 0..<6 where !waitForHittable(about, timeout: 1.5) { app.swipeUp() }
        keep("update-settings-" + name)
        about.tap()
        XCTAssertTrue(app.buttons["settings-update"].waitForExistence(timeout: 5))
        keep("update-about-" + name)
        XCTAssertFalse(alert.exists, "asked once")
        app.terminate()
    }

    func testLaterLeavesTheDotAndTheLine() { walk("zh") }
    func testDarkAndRightToLeft() { walk("ar-dark", ["--dark"], language: "ar", later: "لاحقًا") }
    func testLongTextsAndLargeType() { walk("ru-large", ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"], language: "ru", later: "Позже") }

    func testDoesNotInterruptTyping() {
        launch(["--app-update-late"])
        let editor = app.textViews["chat-message-field"].firstMatch
        editor.tap(); editor.typeText("hello")
        XCTAssertFalse(alert.waitForExistence(timeout: 20), "not while a message is being written")
    }
}
