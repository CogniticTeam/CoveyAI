import XCTest
@testable import CoveyChatCore

final class ComposerHintsTests: XCTestCase {
    func testThirtyDifferentShortLines() {
        let lines = ComposerHints.lines
        XCTAssertEqual(lines.count, 30)
        XCTAssertEqual(Set(lines).count, 30)
        XCTAssertTrue(lines.allSatisfy { $0.count <= 11 })
        XCTAssertFalse(lines.contains("描述一幅图像"))
    }

    func testARoundShowsEveryLineOnceAndNoneTwiceRunning() {
        for _ in 0..<50 {
            var hints = ComposerHints(), seen = [hints.current]
            for _ in 1..<90 { hints.advance(); XCTAssertNotEqual(hints.current, seen.last); seen.append(hints.current) }
            for round in 0..<3 { XCTAssertEqual(Set(seen[(round * 30)..<(round * 30 + 30)]).count, 30) }
        }
    }

    func testLinesThatDoNotFitAreLeftOut() {
        var hints = ComposerHints()
        for _ in 0..<60 { hints.advance { $0.count <= 8 }; XCTAssertLessThanOrEqual(hints.text.count, 8) }
        let before = hints.current
        hints.advance { _ in false }
        XCTAssertNotEqual(hints.current, before)
    }
}
