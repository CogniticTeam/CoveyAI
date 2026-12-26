import XCTest
@testable import CoveyChatCore

final class AllowanceDisplayTests: XCTestCase {
    private struct Plan: Decodable { let id: String; let credits: [String: Int] }

    /// The plans page compares plans instead of showing Credits, so the comparison must match the real limits.
    func testPlanMultiplesMatchTheCatalog() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Covey/Resources/CoveySubscriptionPlans.json")
        let plans = try JSONDecoder().decode([Plan].self, from: Data(contentsOf: url))
        let credits = Dictionary(uniqueKeysWithValues: plans.map { ($0.id, $0.credits) })
        func multiple(_ plan: String, over base: String) throws -> AllowanceMultiple {
            try XCTUnwrap(AllowanceMultiple(of: XCTUnwrap(credits[plan]), over: XCTUnwrap(credits[base])))
        }
        for (plan, base, times, exact) in [("plus", "free", 5, true), ("pro", "free", 10, false), ("max5", "pro", 5, true),
                                           ("max20", "pro", 10, true), ("ultra", "pro", 25, true)] {
            let value = try multiple(plan, over: base)
            XCTAssertEqual(value.times, times, plan)
            XCTAssertEqual(value.isExact, exact, plan)
        }
    }

    func testMultipleIsNeverOverstated() {
        XCTAssertEqual(AllowanceMultiple(of: ["a": 29, "b": 50], over: ["a": 10, "b": 10])?.times, 2)
        XCTAssertEqual(AllowanceMultiple(of: ["a": 25], over: ["a": 10])?.isExact, false)
        XCTAssertNil(AllowanceMultiple(of: ["a": 5], over: ["a": 10]))
        XCTAssertNil(AllowanceMultiple(of: ["a": 5], over: ["a": 0]))
        XCTAssertEqual(AllowanceMultiple(of: ["a": 10], over: ["a": 5, "b": 5])?.times, 2, "a window only one plan has does not count")
        XCTAssertNil(AllowanceMultiple(of: ["a": 5], over: ["b": 5]))
    }

    func testRemainingShareIsWholePercentAndHonestAtBothEnds() throws {
        func share(_ percent: Double) throws -> Double {
            let json = #"{"key":"week","remainingPercent":\#(percent),"limitCredits":400,"availableCredits":1,"resetAt":null}"#
            return try JSONDecoder().decode(AccountQuotaOverview.Window.self, from: Data(json.utf8)).remainingShare
        }
        XCTAssertEqual(try share(77.4), 0.77)
        XCTAssertEqual(try share(99.97), 0.99)
        XCTAssertEqual(try share(0.02), 0.01)
        XCTAssertEqual(try share(0), 0)
        XCTAssertEqual(try share(100), 1)
        XCTAssertEqual(try share(-3), 0)
    }
}
