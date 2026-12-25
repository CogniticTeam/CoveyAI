import XCTest
@testable import CoveyChatCore

final class PresentationStateTests: XCTestCase {
    func testHistoryOpensAndSelectingAConversationClosesIt() {
        var state = AppPresentationState()
        XCTAssertEqual(state.transition(from: nil, to: .history), .history)
        XCTAssertTrue(state.historyOpen)
        XCTAssertNil(state.transition(from: .history, to: nil))
        XCTAssertFalse(state.historyOpen)
    }

    func testModalDismissalReturnsToTheOpenDrawer() {
        var state = AppPresentationState()
        _ = state.transition(from: nil, to: .history)
        XCTAssertEqual(state.transition(from: .history, to: .settings), .settings)
        XCTAssertTrue(state.historyOpen)
        XCTAssertEqual(state.transition(from: .settings, to: nil), .history)
        XCTAssertEqual(state.transition(from: nil, to: .history), .history)
        XCTAssertTrue(state.historyOpen)
        XCTAssertNil(state.transition(from: .history, to: nil))
        XCTAssertFalse(state.historyOpen)
    }

    func testModalOpenedFromChatDoesNotCreateADrawer() {
        for route in [AppSheet.models, .settings] {
            var state = AppPresentationState()
            XCTAssertEqual(state.transition(from: nil, to: route), route)
            XCTAssertNil(state.transition(from: route, to: nil))
            XCTAssertFalse(state.historyOpen)
        }
    }

    func testLoginIsAnOverlayAndClosesTheDrawerOnExit() {
        var state = AppPresentationState()
        _ = state.transition(from: nil, to: .history)
        XCTAssertEqual(state.transition(from: .history, to: .login), .login)
        XCTAssertTrue(state.historyOpen)
        XCTAssertNil(state.modal(for: .login))
        XCTAssertNil(state.transition(from: .login, to: nil))
        XCTAssertFalse(state.historyOpen)
    }

    func testMovingFromLoginToSettingsRetainsTheDrawerOrigin() {
        var state = AppPresentationState()
        _ = state.transition(from: nil, to: .history)
        _ = state.transition(from: .history, to: .login)
        XCTAssertEqual(state.transition(from: .login, to: .settings), .settings)
        XCTAssertEqual(state.dismissing(.settings, current: .settings), .history)
        XCTAssertTrue(state.historyOpen)
    }

    func testStaleDismissalCannotClearANewerDestination() {
        var state = AppPresentationState()
        XCTAssertEqual(state.dismissing(.settings, current: .login), .login)
        XCTAssertEqual(state.dismissing(.settings, current: .models), .models)
        XCTAssertEqual(state.dismissing(.models, current: .history), .history)
        XCTAssertEqual(state.dismissing(nil, current: .settings), .settings)
        XCTAssertNil(state.dismissing(.settings, current: .settings))
        _ = state.transition(from: nil, to: .history)
        XCTAssertEqual(state.dismissing(.settings, current: .settings), .history)
        XCTAssertNil(state.dismissing(.settings, current: nil))
    }

    func testOnlyStandardModalRoutesArePresentedAsSheets() {
        let state = AppPresentationState()
        XCTAssertNil(state.modal(for: nil))
        XCTAssertNil(state.modal(for: .history))
        XCTAssertNil(state.modal(for: .login))
        XCTAssertEqual(state.modal(for: .settings), .settings)
        XCTAssertEqual(state.modal(for: .models), .models)
    }
}

final class PriceScheduleTests: XCTestCase {
    private func model(_ schedule: String) throws -> OfficialModel {
        try JSONDecoder().decode(OfficialModel.self, from: Data(#"{"id":"deepseek-flash","name":"F","efforts":["low"],"enabled":true,"allowed":true,"modes":["chat"]\#(schedule)}"#.utf8))
    }
    private let live = #","schedule":{"period":"offpeak","peakMultiple":2,"nextChangeAt":"2026-12-24T01:00:00.000Z","offsetMinutes":480,"windows":[["09:00","12:00"],["14:00","18:00"]]}"#

    func testPeriodSwapsAtItsChangeAndAnOldAnswerSaysNothing() throws {
        let schedule = try XCTUnwrap(try model(live).option.priceSchedule), next = try XCTUnwrap(schedule.nextChangeAt)
        XCTAssertEqual(schedule.current(at: next.addingTimeInterval(-1)), .init(isPeak: false, nextChangeAt: next))
        XCTAssertEqual(schedule.current(at: next), .init(isPeak: true, nextChangeAt: nil))
        XCTAssertNil(schedule.current(at: next.addingTimeInterval(7201)))
        let beijing = schedule.localWindows(at: next, timeZone: TimeZone(identifier: "Asia/Shanghai")!), newYork = schedule.localWindows(at: next, timeZone: TimeZone(identifier: "America/New_York")!)
        XCTAssertEqual(beijing.hours, ["09:00–12:00", "14:00–18:00"]); XCTAssertTrue(beijing.sameClock)
        XCTAssertEqual(newYork.hours, ["20:00–23:00", "01:00–05:00"]); XCTAssertFalse(newYork.sameClock)
    }

    func testAMissingOrBrokenScheduleNeverHidesTheModel() throws {
        for text in ["", #","schedule":null"#, #","schedule":{"period":"x"}"#, live.replacingOccurrences(of: #""09:00","12:00""#, with: #""12:00","09:00""#), live.replacingOccurrences(of: #""12:00""#, with: #""25:00""#)] {
            XCTAssertNil(try model(text).option.priceSchedule, text)
        }
    }
}
