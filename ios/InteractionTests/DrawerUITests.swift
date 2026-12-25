import XCTest

/// Pulling the drawer out with a swipe on the three main pages, before and during a conversation.
@MainActor
final class DrawerUITests: XCTestCase {
    private var app: XCUIApplication!
    override func setUp() { continueAfterFailure = true }

    private var search: XCUIElement { app.buttons["sidebar-search"] }
    private var toggle: XCUIElement { app.buttons["chat-history-toggle"].firstMatch }
    private var editor: XCUIElement { app.textViews["chat-message-field"].firstMatch }

    private func launch(_ extra: [String] = [], orientation: UIDeviceOrientation = .portrait) {
        XCUIDevice.shared.orientation = orientation
        app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(zh-Hans)", "--sidebar-frame-metrics"] + extra
        app.launch()
        XCTAssertTrue(settles(editor, hittable: true, timeout: 25))
    }
    private func settles(_ target: XCUIElement, hittable: Bool, timeout: TimeInterval = 3) -> Bool {
        let end = Date(timeIntervalSinceNow: timeout)
        while Date() < end { if (target.exists && target.isHittable) == hittable { return true }; Thread.sleep(forTimeInterval: 0.1) }
        return (target.exists && target.isHittable) == hittable
    }
    private func drag(_ from: CGPoint, _ to: CGPoint, velocity: CGFloat = 450, hold: TimeInterval = 0) {
        let origin = app.coordinate(withNormalizedOffset: .zero)
        origin.withOffset(CGVector(dx: from.x, dy: from.y)).press(forDuration: 0.03,
            thenDragTo: origin.withOffset(CGVector(dx: to.x, dy: to.y)), withVelocity: XCUIGestureVelocity(rawValue: velocity), thenHoldForDuration: hold)
    }
    private func swipeRight(x: CGFloat, y: CGFloat) {
        // Little room is left on the right, so the finger is quicker there.
        drag(CGPoint(x: x, y: y), CGPoint(x: min(app.frame.width - 3, x + app.frame.width * 0.55), y: y), velocity: x > app.frame.width / 2 ? 1500 : 450)
    }
    private func shoot(_ name: String) {
        let picture = XCTAttachment(screenshot: app.screenshot()); picture.name = name; picture.lifetime = .keepAlways; add(picture)
    }
    private func close(_ note: String) {
        guard search.isHittable else { return }
        let y = app.frame.height * 0.45
        drag(CGPoint(x: min(300, app.frame.width * 0.45), y: y), CGPoint(x: 3, y: y))
        XCTAssertTrue(settles(search, hittable: false), note + ": a swipe to the left did not close the drawer")
    }
    /// From the left, the middle and the right of the screen.
    private func expectOpens(_ note: String, from places: [CGFloat] = [0.02, 0.4, 0.6], y: CGFloat = 0.4) {
        for x in places {
            swipeRight(x: app.frame.width * x, y: app.frame.height * y)
            XCTAssertTrue(settles(search, hittable: true), "\(note), x=\(x)")
            close(note)
        }
    }
    private func send(_ text: String) {
        editor.tap(); editor.typeText(text)
        app.buttons["chat-send"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["你：" + text].waitForExistence(timeout: 5))
    }

    func testAfterTheFirstRoundAndLaterOnes() {
        // Without history the app starts on the empty page instead of the last conversation.
        launch(["--empty-history"])
        expectOpens("before the first message")
        send("第一轮")
        XCTAssertTrue(app.staticTexts["附件测试回答"].firstMatch.waitForExistence(timeout: 8)); sleep(1)
        expectOpens("after the first round")
        shoot("after-first-round")
        editor.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        swipeRight(x: app.frame.width * 0.3, y: app.frame.height * 0.3)
        XCTAssertTrue(settles(search, hittable: true), "with the keyboard up")
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 3))
        close("keyboard")
        send("第二轮"); sleep(2); send("第三轮"); sleep(2)
        expectOpens("after three rounds")
        toggle.tap()
        XCTAssertTrue(settles(app.buttons["sidebar-new-chat"], hittable: true))
        app.buttons["sidebar-new-chat"].tap()
        XCTAssertTrue(settles(toggle, hittable: true))
        expectOpens("new chat")
        send("新对话第一轮"); sleep(2)
        expectOpens("first round of the new chat")
    }

    /// The very first reply after a launch, without waiting for anything to settle.
    func testRightAfterTheFirstReply() {
        launch(["--empty-history"])
        send("第一轮")
        XCTAssertTrue(app.staticTexts["附件测试回答"].firstMatch.waitForExistence(timeout: 8))
        expectOpens("right after the first reply")
    }

    func testWhileTheReplyIsStreaming() {
        launch(["--empty-history", "--background-reply-fixture"])
        send("第一轮")
        XCTAssertTrue(app.staticTexts["回答已开始。"].firstMatch.waitForExistence(timeout: 8))
        expectOpens("while the reply is written")
        XCTAssertTrue(app.buttons["停止生成"].firstMatch.exists, "still generating")
    }

    func testAConversationOpenedFromHistory() {
        launch(["--reasoning-scroll-fixture"])
        XCTAssertTrue(app.staticTexts["最后一条已完成回答。"].waitForExistence(timeout: 10))
        expectOpens("opened conversation")
    }

    func testAcross() {
        launch(["--reasoning-scroll-fixture"], orientation: .landscapeLeft)
        XCTAssertTrue(app.staticTexts["最后一条已完成回答。"].waitForExistence(timeout: 10))
        // Beside the island there is no page to touch.
        expectOpens("across", from: [0.1, 0.4, 0.6])
    }

    func testScrollingSlantedAndShortSwipesLeaveTheDrawerAlone() {
        launch(["--reasoning-scroll-fixture"])
        let width = app.frame.width, height = app.frame.height
        drag(CGPoint(x: width * 0.3, y: height * 0.3), CGPoint(x: width * 0.6, y: height * 0.6)); sleep(1)
        XCTAssertFalse(search.isHittable, "down and right")
        drag(CGPoint(x: width * 0.4, y: height * 0.6), CGPoint(x: width * 0.42, y: height * 0.3)); sleep(1)
        XCTAssertFalse(search.isHittable, "up")
        drag(CGPoint(x: width * 0.8, y: height * 0.4), CGPoint(x: width * 0.2, y: height * 0.4)); sleep(1)
        XCTAssertFalse(search.isHittable, "left")
        drag(CGPoint(x: 60, y: height * 0.4), CGPoint(x: 130, y: height * 0.4), velocity: 120, hold: 0.4); sleep(1)
        XCTAssertFalse(search.isHittable, "a short slow pull goes back")
        XCTAssertTrue(toggle.isHittable)
    }

    /// Code scrolls back to its start before the drawer comes out.
    func testCodeScrollsFirst() {
        launch(["--content-fixture", "--wide-content"])
        let code = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'from datetime'")).firstMatch
        XCTAssertTrue(code.waitForExistence(timeout: 10))
        let y = code.frame.midY, width = app.frame.width, start = code.frame.minX
        XCTAssertGreaterThan(code.frame.width, width)
        drag(CGPoint(x: width * 0.65, y: y), CGPoint(x: width * 0.15, y: y)); sleep(1)
        XCTAssertLessThan(code.frame.minX, start - 40, "code scrolls")
        shoot("code-scrolled")
        for _ in 0..<6 where code.frame.minX < start - 1 {
            drag(CGPoint(x: width * 0.3, y: y), CGPoint(x: width * 0.9, y: y)); sleep(1)
            XCTAssertFalse(search.isHittable, "the code went back, not the drawer")
        }
        XCTAssertEqual(code.frame.minX, start, accuracy: 1)
        drag(CGPoint(x: width * 0.3, y: y), CGPoint(x: width * 0.9, y: y))
        XCTAssertTrue(settles(search, hittable: true), "code at its start"); close("code")
        drag(CGPoint(x: width * 0.65, y: y), CGPoint(x: width * 0.15, y: y)); sleep(1)
        XCTAssertLessThan(code.frame.minX, start - 40, "code still scrolls afterwards")
    }

    private var tabs: XCUIElementQuery {
        let bar = app.segmentedControls["home-tabs"].buttons
        return bar.count > 0 ? bar : app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'home-tab-'"))
    }
    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }
    /// 1 is the image page, 2 is More.
    private func open(_ page: Int) {
        if tabs.count == 3 { tabs.element(boundBy: page).tap() } else {
            // Two columns: the places are in the sidebar, which is closed again afterwards.
            if !search.isHittable { toggle.tap(); XCTAssertTrue(settles(search, hittable: true)) }
            app.buttons[page == 1 ? "sidebar-images" : "sidebar-more"].tap(); sleep(1)
            close("two columns")
        }
        XCTAssertTrue(element(page == 1 ? "image-composer" : "more-library").waitForExistence(timeout: 5)); sleep(1)
    }

    /// Left, middle and right on the image page and on More, starting on cards as well as between them.
    func testImagesAndMoreFromAnywhere() {
        launch(["--images-fixture", "--empty-history"])
        for page in [1, 2] {
            open(page); shoot("page-\(page)")
            expectOpens("page \(page)")
            expectOpens("page \(page), lower", y: 0.62)
            // The card under the finger was not pressed.
            XCTAssertTrue(toggle.isHittable, "page \(page)")
        }
    }
    func testImagesAndMoreAcross() {
        launch(["--images-fixture", "--empty-history"], orientation: .landscapeLeft)
        for page in [1, 2] { open(page); expectOpens("page \(page) across", from: [0.1, 0.4, 0.6], y: 0.5) }
    }

    /// A field at rest is as good a place to start as any, and is not tapped by it.
    func testFromTheField() {
        launch(["--images-fixture", "--empty-history"])
        for (page, id) in [(0, "chat-message-field"), (1, "image-composer"), (2, "more-search")] {
            if page > 0 { open(page) }
            let field = page == 1 ? element(id).textViews.firstMatch : element(id)
            swipeRight(x: app.frame.width * 0.35, y: field.frame.midY)
            XCTAssertTrue(settles(search, hittable: true), "\(id) \(field.frame), composer \(element(id).frame)"); close(id)
            XCTAssertFalse(app.keyboards.firstMatch.exists, id)
        }
    }

    func testImagePageWithTheKeyboardUp() {
        launch(["--images-fixture", "--empty-history"]); open(1)
        element("image-composer").textViews.firstMatch.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        swipeRight(x: app.frame.width * 0.3, y: app.frame.height * 0.35)
        XCTAssertTrue(settles(search, hittable: true))
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 3), "the drawer is not left behind the keyboard")
    }

    /// The row of kinds goes back to its start before the drawer comes out, and no kind is chosen by a swipe.
    func testCategoriesScrollFirst() throws {
        // Large text, or the row would fit the screen.
        launch(["--images-fixture", "--empty-history", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryXXXL"]); open(1)
        let first = element("image-category-all"), width = app.frame.width
        let y = first.frame.midY, start = first.frame.minX
        drag(CGPoint(x: width * 0.65, y: y), CGPoint(x: width * 0.15, y: y)); sleep(1)
        if first.frame.minX > start - 10 { throw XCTSkip("the row fits this screen") }
        XCTAssertFalse(search.isHittable)
        for _ in 0..<6 where first.frame.minX < start - 1 {
            drag(CGPoint(x: width * 0.15, y: y), CGPoint(x: width * 0.8, y: y)); sleep(1)
            XCTAssertFalse(search.isHittable, "the row went back, not the drawer")
        }
        XCTAssertEqual(first.frame.minX, start, accuracy: 1)
        swipeRight(x: width * 0.3, y: y)
        XCTAssertTrue(settles(search, hittable: true), "row at its start"); close("row")
        XCTAssertTrue(first.isSelected)
        drag(CGPoint(x: width * 0.65, y: y), CGPoint(x: width * 0.15, y: y)); sleep(1)
        XCTAssertLessThan(first.frame.minX, start - 10, "the row still scrolls afterwards")
    }

    func testScrollingAndTheTabBarLeaveTheDrawerAloneOnEveryPage() throws {
        launch(["--images-fixture", "--empty-history"])
        let width = app.frame.width, height = app.frame.height
        for page in [1, 2] {
            open(page)
            drag(CGPoint(x: width * 0.4, y: height * 0.65), CGPoint(x: width * 0.42, y: height * 0.35))
            drag(CGPoint(x: width * 0.3, y: height * 0.35), CGPoint(x: width * 0.6, y: height * 0.65)); sleep(1)
            XCTAssertFalse(search.isHittable, "page \(page)")
        }
        try XCTSkipUnless(app.segmentedControls["home-tabs"].exists, "no bar along the bottom")
        tabs.element(boundBy: 0).press(forDuration: 0.3, thenDragTo: tabs.element(boundBy: 1), withVelocity: .slow, thenHoldForDuration: 0.3)
        XCTAssertTrue(settles(element("image-composer"), hittable: true))
        XCTAssertFalse(search.isHittable, "sliding along the bar")
    }

    /// The conversation a picture opens is pushed over the image page: a swipe from the edge leads back.
    func testAPicturesConversationKeepsGoingBack() {
        launch(["--images-fixture", "--empty-history", "--image-wait", "1"]); open(1)
        let field = element("image-composer").textViews.firstMatch
        field.tap(); field.typeText("小狗"); element("image-send").tap()
        XCTAssertTrue(element("chat-back").waitForExistence(timeout: 6)); sleep(3)
        swipeRight(x: app.frame.width * 0.45, y: app.frame.height * 0.35); sleep(1)
        XCTAssertFalse(search.isHittable); XCTAssertTrue(element("chat-back").isHittable)
        drag(CGPoint(x: 4, y: app.frame.height * 0.5), CGPoint(x: app.frame.width * 0.85, y: app.frame.height * 0.5))
        XCTAssertTrue(settles(element("chat-back"), hittable: false), "the edge leads back")
        XCTAssertFalse(search.isHittable)
        // On More: a panel keeps the swipe as well.
        open(2); element("more-voice").tap()
        XCTAssertTrue(app.buttons["panel-close"].waitForExistence(timeout: 5))
        swipeRight(x: app.frame.width * 0.4, y: app.frame.height * 0.5); sleep(1)
        XCTAssertTrue(app.buttons["panel-close"].isHittable)
    }
}
