import Foundation
import XCTest
@testable import CoveyChatCore

final class WelcomeLinesTests: XCTestCase {
    override func tearDown() { L10n.use(.system); super.tearDown() }

    func testEveryPartOfTheDayOffersAtLeastTwentyDistinctLines() {
        L10n.use(.simplifiedChinese)
        XCTAssertEqual(WelcomeLines.general.count, 16)
        for slot in WelcomeLines.DaySlot.allCases {
            XCTAssertEqual(WelcomeLines.lines(for: slot).count, 3)
            let ids = WelcomeLines.ids(for: slot)
            XCTAssertEqual(ids.count, 20)
            let texts = ids.map(WelcomeLines.text(for:))
            XCTAssertEqual(Set(texts).count, texts.count, "Duplicate welcome line for \(slot)")
        }
        XCTAssertEqual(WelcomeLines.text(for: WelcomeLines.classicID), "相逢于此，畅叙所思")
        XCTAssertEqual(WelcomeLines.text(for: "general.99"), "相逢于此，畅叙所思")
        XCTAssertEqual(WelcomeLines.text(for: "lunch.0"), "相逢于此，畅叙所思")
    }

    func testDaySlotsMatchDesktop() {
        let slots = [4, 5, 11, 12, 17, 18, 22, 23, 0].map(WelcomeLines.DaySlot.init(hour:))
        XCTAssertEqual(slots, [.night, .morning, .morning, .afternoon, .afternoon, .evening, .evening, .night, .night])
    }

    func testRotationNeverRepeatsThePreviousLineAndReachesEveryLine() {
        let defaults = MemoryDefaults(suiteName: nil)!
        var last: String?
        var seen = Set<String>()
        for _ in 0..<3000 {
            let id = WelcomeLines.next(hour: 9, defaults: defaults)
            XCTAssertNotEqual(id, last)
            seen.insert(id)
            last = id
        }
        XCTAssertEqual(seen, Set(WelcomeLines.ids(for: .morning)))
        let ids = WelcomeLines.ids(for: .night)
        for previous in [WelcomeLines.classicID, "night.2", "general.15"] {
            XCTAssertNotEqual(WelcomeLines.pick(from: ids, last: previous, random: { _ in 0 }), previous)
            XCTAssertNotEqual(WelcomeLines.pick(from: ids, last: previous, random: { $0 - 1 }), previous)
        }
        XCTAssertEqual(WelcomeLines.pick(from: ["only"], last: "only"), "only")
    }

    func testEveryBundledLanguageTranslatesEveryLine() throws {
        L10n.use(.simplifiedChinese)
        let keys = [WelcomeLines.classic] + WelcomeLines.general + WelcomeLines.DaySlot.allCases.flatMap(WelcomeLines.lines(for:))
        let resources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Covey/Resources")
        let missing = "missing-welcome-line"
        for language in AppLanguage.allCases where language != .system {
            let bundle = try XCTUnwrap(Bundle(url: resources.appending(path: language.resourceCode + ".lproj")))
            var translations: [String] = []
            for key in keys {
                let value = bundle.localizedString(forKey: key, value: missing, table: "Localizable")
                XCTAssertNotEqual(value, missing, "Missing \(key) in \(language.resourceCode)")
                XCTAssertFalse(value.trimmingCharacters(in: .whitespaces).isEmpty)
                if language == .englishUS || language == .englishUK { XCTAssertNotEqual(value, key) }
                translations.append(value)
            }
            XCTAssertEqual(Set(translations).count, translations.count, "Duplicate translation in \(language.resourceCode)")
        }
    }
}
