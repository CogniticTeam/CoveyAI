import XCTest

/// Loading placeholders: shown while a slow read lasts, read out once as "Loading", gone when the content is there.
@MainActor
final class SkeletonUITests: XCTestCase {
    private var app: XCUIApplication!
    override func setUp() { continueAfterFailure = true }

    private var placeholder: XCUIElement { app.descendants(matching: .any).matching(identifier: "skeleton").firstMatch }

    private func openSettings(slow: Bool, dark: Bool = false) {
        XCUIDevice.shared.orientation = .portrait
        app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(zh-Hans)", "--device-settings-fixture"] + (slow ? ["--slow-load", "8"] : []) + (dark ? ["--dark"] : [])
        app.launch()
        let history = app.buttons["打开聊天历史"]
        XCTAssertTrue(history.waitForExistence(timeout: 25))
        history.tap()
        let account = app.buttons["sidebar-account"]
        XCTAssertTrue(account.waitForExistence(timeout: 5))
        account.tap()
    }

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    func testAllowanceShowsPlaceholdersWhileASlowReadLasts() {
        for dark in [false, true] {
            openSettings(slow: true, dark: dark)
            let entry = app.buttons["settings-subscription-quota"]
            XCTAssertTrue(entry.waitForExistence(timeout: 5))
            entry.tap()
            XCTAssertTrue(placeholder.waitForExistence(timeout: 6), "placeholders stand in for the allowance")
            XCTAssertEqual(placeholder.label, "正在加载")
            XCTAssertFalse(app.staticTexts["剩余 77%"].exists)
            keep("ios-skeleton-quota-" + (dark ? "dark" : "light"))
            XCTAssertTrue(app.staticTexts["剩余 77%"].firstMatch.waitForExistence(timeout: 15))
            XCTAssertFalse(placeholder.exists, "nothing is left once the allowance is there")
            app.terminate()
        }
    }

    func testDevicesShowAPlaceholderRowThenTheDevices() {
        openSettings(slow: true)
        app.buttons["settings-account"].tap()
        app.buttons["settings-devices"].tap()
        XCTAssertTrue(placeholder.waitForExistence(timeout: 6))
        XCTAssertEqual(placeholder.label, "正在加载")
        keep("ios-skeleton-devices")
        XCTAssertTrue(app.buttons["device-session-fixture-mac"].waitForExistence(timeout: 15))
        XCTAssertFalse(placeholder.exists)
    }

    func testAQuickReadShowsTheContentWithNoPlaceholderLeft() {
        openSettings(slow: false)
        let entry = app.buttons["settings-subscription-quota"]
        XCTAssertTrue(entry.waitForExistence(timeout: 5))
        entry.tap()
        XCTAssertTrue(app.staticTexts["剩余 77%"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(placeholder.exists)
    }
}
