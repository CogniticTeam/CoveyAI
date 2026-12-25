import XCTest

/// The image page and pictures in a conversation, against the stand-in service in FixtureApp. No real model is called.
@MainActor
final class ImageUITests: XCTestCase {
    private var app: XCUIApplication!
    override func setUp() { continueAfterFailure = false }

    private func launch(_ extra: [String] = []) {
        app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(" + (ProcessInfo.processInfo.environment["UI_LANGUAGE"] ?? "zh-Hans") + ")", "--images-fixture", "--empty-history", "--docked-history-default", "--image-wait", "4"] + extra
        app.launch()
        let tabs = app.segmentedControls["home-tabs"].buttons, row = element("sidebar-images")
        let ready = NSPredicate { _, _ in tabs.count == 3 || (row.exists && row.isHittable) }
        expectation(for: ready, evaluatedWith: nil)
        waitForExpectations(timeout: 25)
        // Two columns have the same places in the sidebar instead of a bar.
        if tabs.count == 3 { tabs.element(boundBy: 1).tap() } else { row.tap() }
        XCTAssertTrue(element("image-composer").waitForExistence(timeout: 15))
    }
    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }
    /// The cards are made as they scroll in, so one further down is looked for.
    private func reveal(_ id: String) -> XCUIElement {
        let item = element(id)
        // Clear of the field and the tab bar, which lie over the lower end of the page.
        for _ in 0..<14 where !(item.exists && item.isHittable && item.frame.midY < app.frame.height * 0.78) {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)))
        }
        return item
    }
    private func shoot(_ name: String) {
        let picture = XCTAttachment(screenshot: app.screenshot()); picture.name = name; picture.lifetime = .keepAlways; add(picture)
    }
    private func send(_ text: String) {
        let field = element("image-composer").textViews.firstMatch
        field.tap(); field.typeText(text)
        element("image-send").tap()
    }

    /// The number beside the flock is an estimate: it rises, is read out in steps of ten, and is gone with the flock.
    func testAnEstimateRisesWhileThePictureIsMade() {
        launch(["--image-wait", "12"])
        send("沙滩上的一只小狗")
        let task = element("image-task-generating")
        XCTAssertTrue(task.waitForExistence(timeout: 8))
        var seen: [Int] = [], spoken: [String] = []
        for _ in 0..<5 {
            if let value = task.value as? String, let number = Int(value.filter(\.isNumber)) { seen.append(number); spoken.append(value) }
            Thread.sleep(forTimeInterval: 0.8)
        }
        shoot("flock")
        XCTAssertGreaterThanOrEqual(seen.count, 4, "\(seen)")
        XCTAssertTrue(seen.allSatisfy { $0 < 100 && $0 % 10 == 0 }, "\(seen)")
        XCTAssertEqual(seen, seen.sorted(), "it never goes back")
        XCTAssertGreaterThan(seen.last ?? 0, seen.first ?? 0)
        XCTAssertTrue(spoken.allSatisfy { $0.hasPrefix("约 ") }, "\(spoken)")
        XCTAssertTrue(element("image-actions").waitForExistence(timeout: 14))
        XCTAssertFalse(element("image-task-generating").exists)
        shoot("arrived")
    }

    func testAPictureFromRequestToEdit() {
        launch()
        XCTAssertTrue(element("image-model").exists)
        shoot("1-page")
        send("沙滩上的一只小狗")
        XCTAssertTrue(element("chat-back").waitForExistence(timeout: 5))
        XCTAssertTrue(element("image-task-generating").waitForExistence(timeout: 6))
        shoot("2-generating")
        XCTAssertTrue(element("image-actions").waitForExistence(timeout: 12))
        shoot("3-completed")
        XCTAssertFalse(element("image-stop").exists)

        element("image-edit").tap()
        let canvas = element("image-editor-canvas")
        XCTAssertTrue(canvas.waitForExistence(timeout: 5))
        canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.2)).press(forDuration: 0.05, thenDragTo: canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.5)))
        canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.8)).tap()
        shoot("4-editor")
        XCTAssertTrue(element("image-editor-undo").isEnabled)
        let field = app.textViews.firstMatch
        field.tap(); field.typeText("把天空改成橙色")
        element("image-editor-send").tap()
        XCTAssertTrue(element("image-source").waitForExistence(timeout: 12))
        let pictures = app.descendants(matching: .any).matching(identifier: "image-task-completed")
        expectation(for: NSPredicate(format: "count == 2"), evaluatedWith: pictures)
        waitForExpectations(timeout: 15)
        let saves = app.buttons.matching(identifier: "image-save")
        expectation(for: NSPredicate(format: "hittable == true"), evaluatedWith: saves.element(boundBy: saves.count - 1))
        waitForExpectations(timeout: 5)
        shoot("5-edited")

        pictures.element(boundBy: 1).coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.6)).tap()
        XCTAssertTrue(element("image-viewer-close").waitForExistence(timeout: 5))
        XCTAssertEqual(element("image-viewer-counter").label, "2 / 2")
        shoot("6-viewer")
        element("image-viewer-compare").press(forDuration: 1.2)
        element("image-viewer-strip-0").tap()
        XCTAssertTrue(app.staticTexts["1 / 2"].waitForExistence(timeout: 3))
        shoot("6b-viewer-first")
        let picture = app.images.matching(identifier: "image-viewer-image").allElementsBoundByIndex.first { $0.isHittable }!
        picture.doubleTap()
        shoot("6c-viewer-zoomed")
        // Enlarged, a drag moves the picture and closes nothing.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7)))
        XCTAssertTrue(element("image-viewer-close").exists)
        picture.doubleTap()
        picture.tap()
        XCTAssertTrue(element("image-viewer-close").waitForNonExistence(timeout: 3))
        shoot("6d-viewer-plain")
        picture.tap()
        XCTAssertTrue(element("image-viewer-close").waitForExistence(timeout: 3))
        picture.swipeLeft()
        XCTAssertTrue(app.staticTexts["2 / 2"].waitForExistence(timeout: 3))
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: 0.85)))
        XCTAssertTrue(element("image-viewer-close").waitForNonExistence(timeout: 4))
        // Back as from any pushed page: a drag from the edge.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)))
        expectation(for: NSPredicate(format: "hittable == true"), evaluatedWith: element("image-model"))
        waitForExpectations(timeout: 4)
        XCTAssertFalse(element("chat-back").isHittable)
        shoot("7-back")
        app.segmentedControls["home-tabs"].buttons.element(boundBy: 0).tap()
        XCTAssertTrue(element("chat-history-toggle").waitForExistence(timeout: 5))
        XCTAssertFalse(element("chat-back").exists)
        shoot("8-home")
    }

    /// The same few screens on any device, posture and text size, for looking at.
    func testScreensForLooking() {
        launch(["--template-samples"])
        shoot("a-page")
        reveal("image-template-clean-background").tap()
        XCTAssertTrue(element("image-template-close").waitForExistence(timeout: 4))
        shoot("b-panel")
        element("image-template-close").tap()
        send("沙滩上的一只小狗")
        XCTAssertTrue(element("image-task-generating").waitForExistence(timeout: 10))
        shoot("c-generating")
        XCTAssertTrue(element("image-actions").waitForExistence(timeout: 15))
        sleep(1)
        shoot("d-completed")
        element("image-task-completed").coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.3)).tap()
        XCTAssertTrue(element("image-viewer-close").waitForExistence(timeout: 5))
        sleep(1)
        shoot("e-viewer")
        element("image-viewer-edit").tap()
        XCTAssertTrue(element("image-editor-canvas").waitForExistence(timeout: 5))
        shoot("f-editor")
        element("image-editor-close").tap()
    }

    func testStoppingSaysWhatItCostsFirst() {
        launch(["--image-wait", "20"])
        send("A small dog")
        XCTAssertTrue(element("image-task-generating").waitForExistence(timeout: 8))
        element("image-stop").tap()
        XCTAssertTrue(app.alerts.staticTexts["已经开始生成，停止后仍会使用这次的额度。"].waitForExistence(timeout: 3))
        shoot("stop-question")
        app.alerts.buttons["停止"].tap()
        XCTAssertTrue(element("image-retry").waitForExistence(timeout: 5))
    }

    func testAFailureExplainsItselfAndCanBeRepeated() {
        launch(["--image-fails"])
        send("A small dog")
        XCTAssertTrue(app.alerts.staticTexts["生成图片超时"].waitForExistence(timeout: 15))
        shoot("failure")
        app.alerts.buttons["关闭"].tap()
        XCTAssertTrue(element("image-retry").exists)
    }

    func testTemplates() {
        launch(["--template-samples"])
        shoot("template-cards")
        element("image-category-design").tap()
        XCTAssertFalse(element("image-template-film-look").exists)
        reveal("image-template-logo-draft").tap()
        XCTAssertTrue(element("image-template-use").waitForExistence(timeout: 3))
        shoot("template-text")
        element("image-template-use").tap()
        XCTAssertTrue(element("image-send").waitForExistence(timeout: 3))
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 3))
        shoot("template-in-field")
        element("image-category-photo").tap()
        reveal("image-template-film-look").tap()
        XCTAssertTrue(element("image-template-library").waitForExistence(timeout: 3))
        shoot("template-photo")
        element("image-template-close").tap()
    }

    /// Screens and a calm run-through for people to look at, with really generated pictures. `PICTURES` names
    /// the folder in the app's data they were copied into. Skipped without it.
    func testWithRealPictures() throws {
        guard let folder = ProcessInfo.processInfo.environment["PICTURES"], !folder.isEmpty else { throw XCTSkip("PICTURES is not set") }
        launch(["--template-samples", "--picture-folder", folder])
        sleep(2)
        shoot("real-1-page")
        reveal("image-template-first-snow").tap()
        XCTAssertTrue(element("image-template-close").waitForExistence(timeout: 4))
        sleep(1)
        shoot("real-2-panel")
        element("image-template-close").tap()
        send("秋天的林间木屋，门前一条弯弯的土路")
        XCTAssertTrue(element("image-actions").waitForExistence(timeout: 15))
        sleep(2)
        shoot("real-3-answer")
        element("image-edit").tap()
        XCTAssertTrue(element("image-editor-canvas").waitForExistence(timeout: 5))
        let field = app.textViews.firstMatch
        field.tap(); field.typeText("换成雪后的清晨，构图不变")
        element("image-editor-send").tap()
        let pictures = app.descendants(matching: .any).matching(identifier: "image-task-completed")
        expectation(for: NSPredicate(format: "count == 2"), evaluatedWith: pictures)
        waitForExpectations(timeout: 20)
        sleep(2)
        shoot("real-4-edited")
        pictures.element(boundBy: 1).coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.5)).tap()
        XCTAssertTrue(element("image-viewer-close").waitForExistence(timeout: 5))
        sleep(2)
        shoot("real-5-viewer")
        let first = element("image-viewer-strip-0")
        guard first.exists else { return } // The viewer before the redesign has no strip.
        element("image-viewer-compare").press(forDuration: 1.5)
        sleep(1)
        first.tap()
        sleep(1)
        shoot("real-6-first")
        let picture = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
        picture.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.45)))
        sleep(1)
        picture.doubleTap()
        sleep(1)
        shoot("real-7-zoomed")
        picture.doubleTap()
        sleep(1)
        picture.tap()
        sleep(2)
        picture.tap()
        sleep(2)
        shoot("real-8-controls-back")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: 0.85)))
        XCTAssertTrue(element("image-viewer-close").waitForNonExistence(timeout: 4))
        sleep(1)
    }

    /// The field's hints change by themselves, and stop once someone starts typing.
    func testHintsChangeUntilSomeoneStarts() {
        let folder = ProcessInfo.processInfo.environment["PICTURES"].map { ["--picture-folder", $0] } ?? []
        launch(["--template-samples"] + folder)
        for index in 1...4 { shoot("hint-\(index)"); usleep(4_300_000) }
        let field = element("image-composer").textViews.firstMatch
        field.tap()
        sleep(1)
        shoot("hint-focused")
        sleep(6)
        shoot("hint-focused-later")
        field.typeText("A")
        XCTAssertTrue(element("image-send").waitForExistence(timeout: 3))
    }

    private func openWatermarkPage(_ extra: [String] = []) {
        launch(["--watermark"] + extra)
        app.segmentedControls["home-tabs"].buttons.element(boundBy: 0).tap()
        element("chat-history-toggle").tap()
        XCTAssertTrue(element("sidebar-account").waitForExistence(timeout: 5)); sleep(1)
        element("sidebar-account").tap()
        XCTAssertTrue(element("settings-data-management").waitForExistence(timeout: 5)); element("settings-data-management").tap()
        XCTAssertTrue(element("settings-image-watermark").waitForExistence(timeout: 5)); shoot("mark-1-row")
        element("settings-image-watermark").tap()
        XCTAssertTrue(app.switches["watermark-switch"].firstMatch.waitForExistence(timeout: 5))
        sleep(1)
    }
    private var mark: XCUIElement { app.switches["watermark-switch"].firstMatch }
    private func flip() { (mark.switches.firstMatch.exists ? mark.switches.firstMatch : mark).tap() }

    func testTheWatermarkComesOffAfterAgreeing() {
        openWatermarkPage()
        XCTAssertEqual(mark.value as? String, "1"); shoot("mark-2-on")
        flip()
        XCTAssertTrue(element("watermark-agree").waitForExistence(timeout: 3)); sleep(1); shoot("mark-3-question")
        element("watermark-cancel").tap()
        // Again and again: a refused change must not make the next tap count for nothing.
        for round in 0..<4 {
            XCTAssertTrue(element("watermark-agree").waitForNonExistence(timeout: 3))
            XCTAssertEqual(mark.value as? String, "1", "nothing changes without agreeing")
            flip()
            XCTAssertTrue(element("watermark-agree").waitForExistence(timeout: 3), "after cancel \(round)")
            element("watermark-cancel").tap()
        }
        XCTAssertTrue(element("watermark-agree").waitForNonExistence(timeout: 3))
        for round in 0..<4 {
            flip()
            XCTAssertTrue(element("watermark-agree").waitForExistence(timeout: 3), "round \(round)")
            element("watermark-agree").tap()
            expectation(for: NSPredicate(format: "value == '0'"), evaluatedWith: mark); waitForExpectations(timeout: 5)
            if round == 0 { sleep(1); shoot("mark-4-off") }
            flip()
            expectation(for: NSPredicate(format: "value == '1'"), evaluatedWith: mark); waitForExpectations(timeout: 5)
            XCTAssertFalse(element("watermark-agree").exists)
        }
    }

    func testAFailedWatermarkChangeGoesBack() {
        openWatermarkPage(["--watermark-fails"])
        flip()
        XCTAssertTrue(element("watermark-agree").waitForExistence(timeout: 3))
        element("watermark-agree").tap()
        XCTAssertTrue(app.alerts.firstMatch.waitForExistence(timeout: 5)); sleep(1); shoot("mark-5-failed")
        app.alerts.buttons.element(boundBy: 0).tap()
        XCTAssertEqual(mark.value as? String, "1")
    }

    private func launchForWords(_ extra: [String]) { launch(extra); send("A small dog") }

    func testAPictureCanBeReported() {
        launchForWords([])
        XCTAssertTrue(element("image-actions").waitForExistence(timeout: 15)); sleep(1)
        for viewer in [false, true] {
            if viewer {
                element("image-task-completed").coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.3)).tap()
                XCTAssertTrue(element("image-viewer-more").waitForExistence(timeout: 5)); sleep(1)
            }
            element(viewer ? "image-viewer-more" : "image-more").tap()
            let report = app.buttons.matching(NSPredicate(format: "label IN %@", ["举报图片", "檢舉圖片", "舉報圖片", "Report Image", "Report image"])).firstMatch
            XCTAssertTrue(report.waitForExistence(timeout: 3)); shoot(viewer ? "report-3-viewer-menu" : "report-1-menu")
            report.tap()
            let submit = element("reply-feedback-submit")
            XCTAssertTrue(submit.waitForExistence(timeout: 4)); sleep(1); shoot(viewer ? "report-4-viewer-form" : "report-2-form")
            submit.tap()
            XCTAssertTrue(submit.waitForNonExistence(timeout: 5)); XCTAssertFalse(app.alerts.firstMatch.exists)
        }
    }

    func testAUsedUpAllowanceIsExplained() {
        launchForWords(["--images-exhausted"])
        XCTAssertTrue(app.alerts.firstMatch.waitForExistence(timeout: 8)); sleep(1); shoot("words-exhausted")
    }

    func testNoNetworkIsExplained() {
        launchForWords(["--images-offline"])
        XCTAssertTrue(app.alerts.firstMatch.waitForExistence(timeout: 40)); sleep(1); shoot("words-offline")
        app.alerts.buttons.element(boundBy: 0).tap()
    }

    /// The whole page, card by card: Desktop's ideas with the pictures that come with the app, and the line under them.
    func testIdeasWithTheirPictures() {
        launch(); sleep(2); shoot("ideas-01")
        let note = element("image-ideas-note")
        for index in 2...16 where !(note.exists && note.isHittable) {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.62)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.22)))
            usleep(700_000); shoot(String(format: "ideas-%02d", index))
        }
        XCTAssertTrue(note.exists)
        reveal("image-template-logo-draft").tap()
        XCTAssertTrue(element("image-template-use").waitForExistence(timeout: 4)); sleep(1); shoot("ideas-panel")
        XCTAssertFalse(app.staticTexts["AI 生成"].exists || app.staticTexts["AI-generated"].exists)
    }

    /// Without a list from the service the app's own is shown, complete with its pictures.
    func testCardsWithoutSamples() {
        launch(); sleep(1); shoot("words-no-samples")
        element("image-category-design").tap()
        reveal("image-template-logo-draft").tap()
        XCTAssertTrue(element("image-template-use").waitForExistence(timeout: 4)); sleep(1); shoot("words-no-samples-panel")
    }

    /// Not offered by the server: no tab, no entry in the settings.
    func testWithoutTheServiceThereIsNoImagePage() {
        app = XCUIApplication(); app.launchArguments = ["-AppleLanguages", "(zh-Hans)", "--empty-history"]; app.launch()
        XCTAssertTrue(app.textViews["chat-message-field"].firstMatch.waitForExistence(timeout: 20)); sleep(2)
        XCTAssertNotEqual(app.segmentedControls["home-tabs"].buttons.count, 3); XCTAssertFalse(element("sidebar-images").exists)
        shoot("words-not-offered")
    }

    /// Every company that receives something is named before anything is sent, and declining sends nothing.
    func testConsentNamesEveryCompany() {
        launchForWords(["--ai-consent-fixture"])
        let question = app.alerts.firstMatch
        XCTAssertTrue(question.waitForExistence(timeout: 8)); sleep(1); shoot("consent")
        for name in ["火山引擎", "Cloudflare"] {
            XCTAssertTrue(question.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch.exists, name)
        }
        question.buttons.matching(NSPredicate(format: "label IN %@", ["不授权", "不授權", "Don’t Authorize"])).firstMatch.tap()
        XCTAssertTrue(question.waitForNonExistence(timeout: 4)); sleep(1); shoot("consent-declined")
        XCTAssertFalse(element("image-task-generating").exists); XCTAssertTrue(element("image-send").isHittable, "what was written stays")
    }

    /// Files in the field and in a sent message.
    func testFilesForLooking() {
        app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(" + (ProcessInfo.processInfo.environment["UI_LANGUAGE"] ?? "zh-Hans") + ")", "--empty-history", "--files-draft"]; app.launch()
        let card = app.otherElements.matching(identifier: "attachment-card")
        XCTAssertTrue(card.element(boundBy: 2).waitForExistence(timeout: 25)); sleep(1); shoot("files-1-draft")
        let field = app.textViews["chat-message-field"].firstMatch
        field.tap(); field.typeText("Hi"); sleep(1); shoot("files-2-typing")
        app.buttons["chat-send"].firstMatch.tap(); sleep(4); shoot("files-3-sent")
        card.element(boundBy: card.count - 1).swipeRight(); sleep(1); shoot("files-4-scrolled")
    }
}
