import XCTest
@testable import CoveyChatCore

/// Geometry of iPhone Duo's inner display in points, as the iOS 27.2 simulator's reserved regions report it:
/// 951 x 669 across with a vertical fold, 669 x 951 upright with a horizontal one.
final class DisplayFoldLayoutTests: XCTestCase {
    private let book = CGSize(width: 951, height: 669)
    private let laptop = CGSize(width: 669, height: 951)

    func testBookFoldIsVertical() {
        let fold = DisplayFold.classify([CGRect(x: 455.5, y: 0, width: 40, height: 669)], in: book)
        XCTAssertEqual(fold, .vertical(minX: 455.5, maxX: 495.5))
        XCTAssertNil(fold?.horizontalBand)
    }

    func testLaptopFoldIsHorizontal() {
        let fold = DisplayFold.classify([CGRect(x: 0, y: 455.5, width: 669, height: 40)], in: laptop)
        XCTAssertEqual(fold, .horizontal(minY: 455.5, maxY: 495.5))
    }

    func testFlatOrEdgeRegionsAreNotFolds() {
        XCTAssertNil(DisplayFold.classify([], in: book))
        // A camera or status capsule at an edge is an occlusion, never a fold.
        XCTAssertNil(DisplayFold.classify([CGRect(x: 863, y: 0, width: 88, height: 100)], in: book))
        // A Split View window narrower than the fold region's split cannot use it.
        XCTAssertNil(DisplayFold.classify([CGRect(x: 0, y: 0, width: 30, height: 924)], in: CGSize(width: 400, height: 924)))
        XCTAssertNil(DisplayFold.classify([CGRect(x: 455.5, y: 0, width: 40, height: 669)], in: .zero))
    }

    func testBookPostureSplitsHistoryAndChatAtTheFold() {
        let layout = AppWindowLayout(width: 951, expandedHandset: true, fold: .vertical(minX: 455.5, maxX: 495.5))
        XCTAssertTrue(layout.usesDockedSidebar)
        XCTAssertTrue(layout.requiresHistoryColumn)
        XCTAssertFalse(layout.showsDockedDivider)
        XCTAssertEqual(layout.dockedSidebarWidth, 455)
        XCTAssertEqual(layout.chatOffset(historyProgress: 1), 496)
        XCTAssertEqual(layout.chatWidth(historyProgress: 1), 951 - 496)
        // Nothing of either column lies on the fold.
        XCTAssertGreaterThanOrEqual(layout.chatOffset(historyProgress: 1), 495.5)
        XCTAssertLessThanOrEqual(layout.historyWidth, 455.5)
    }

    func testAFlatInnerDisplayOpensHistoryOverTheChat() {
        XCTAssertFalse(AppWindowLayout(width: 951, compactHeight: true, expandedHandset: true).usesDockedSidebar)
        XCTAssertFalse(AppWindowLayout(width: 669, expandedHandset: true).usesDockedSidebar)
        XCTAssertFalse(AppWindowLayout(width: 475, expandedHandset: true).usesDockedSidebar)
        XCTAssertFalse(AppWindowLayout(width: 402).usesDockedSidebar)
    }

    func testBookPostureKeepsTwoColumnsWithAccessibilityText() {
        let layout = AppWindowLayout(width: 951, accessibilityText: true, expandedHandset: true,
                                     fold: .vertical(minX: 455.5, maxX: 495.5))
        XCTAssertTrue(layout.usesDockedSidebar)
    }

    func testAFoldTooCloseToAnEdgeFallsBackToTheNormalLayout() {
        let layout = AppWindowLayout(width: 900, expandedHandset: true, fold: .vertical(minX: 200, maxX: 230))
        XCTAssertNil(layout.bookFold)
        XCTAssertFalse(layout.requiresHistoryColumn)
        XCTAssertFalse(layout.usesDockedSidebar)
    }

    /// Insets as the iOS 27.2 simulator reports them for each display and orientation.
    func testSideRailFollowsTheClock() {
        let open = AppWindowGeometry(width: 951, height: 669, bottomInset: 34, trailingInset: 84, isPhone: true, hasDisplayFold: true)
        XCTAssertEqual(open.sideRail, AppSideRail(controlsTop: 124))
        XCTAssertEqual(AppWindowGeometry(width: 466, height: 678, bottomInset: 34, trailingInset: 84, isPhone: true).sideRail,
                       AppSideRail(controlsTop: 168))
        XCTAssertEqual(AppWindowGeometry(width: 951, height: 669, leadingInset: 84, isPhone: true, hasDisplayFold: true).sideRail?.isLeading, true)
        // Upright the clock is on top; other phones and tablets have no strip.
        XCTAssertNil(AppWindowGeometry(width: 669, height: 951, topInset: 82, bottomInset: 34, isPhone: true, hasDisplayFold: true).sideRail)
        XCTAssertNil(AppWindowGeometry(width: 956, height: 440, leadingInset: 62, trailingInset: 62, isPhone: true).sideRail)
        XCTAssertNil(AppWindowGeometry(width: 1194, height: 834, topInset: 24).sideRail)
    }

    func testOnlyTheColumnBesideTheRailMakesRoomForIt() {
        let rail = AppSideRail(controlsTop: 124)
        XCTAssertEqual(rail.clearance(columnStart: 0, columnWidth: 951, windowWidth: 951), AppHeaderClearance(trailing: 72))
        XCTAssertEqual(rail.clearance(columnStart: 0, columnWidth: 455, windowWidth: 951), AppHeaderClearance())
        XCTAssertEqual(rail.clearance(columnStart: 496, columnWidth: 455, windowWidth: 951), AppHeaderClearance(trailing: 72))
        XCTAssertEqual(AppSideRail(isLeading: true, controlsTop: 124).clearance(columnStart: 0, columnWidth: 951, windowWidth: 951),
                       AppHeaderClearance(leading: 72))
    }

    func testFlatLayoutIsUnchanged() {
        let flat = AppWindowLayout(width: 951)
        XCTAssertNil(flat.bookFold)
        XCTAssertTrue(flat.showsDockedDivider)
        XCTAssertEqual(flat.dockedChatStart, flat.dockedSidebarWidth + 1)
        // A laptop fold does not split the columns side by side.
        XCTAssertEqual(AppWindowLayout(width: 669, expandedHandset: true, fold: .horizontal(minY: 455.5, maxY: 495.5)),
                       AppWindowLayout(width: 669, expandedHandset: true))
    }

    func testLaptopPostureMovesTheComposerBelowTheFold() {
        let placement = ChatFoldPlacement.resolve(fold: .horizontal(minY: 455.5, maxY: 495.5), canvasHeight: 951,
                                                  composerHeight: 70, footerHeight: 20)
        XCTAssertEqual(placement?.composerTop, 495.5 + ChatFoldPlacement.foldSpacing)
        XCTAssertEqual(placement?.transcriptBottomInset, 951 - 455.5)
    }

    func testLaptopPostureFallsBackWhenTheKeyboardLeavesNoRoomBelowTheFold() {
        // The keyboard-adjusted viewport ends just under the fold.
        XCTAssertNil(ChatFoldPlacement.resolve(fold: .horizontal(minY: 455.5, maxY: 495.5), canvasHeight: 540,
                                               composerHeight: 70, footerHeight: 0))
        // Room for the composer between the fold and the keyboard keeps the split.
        XCTAssertNotNil(ChatFoldPlacement.resolve(fold: .horizontal(minY: 455.5, maxY: 495.5), canvasHeight: 600,
                                                  composerHeight: 70, footerHeight: 0))
    }

    func testBookFoldOrNoFoldNeverMovesTheComposer() {
        XCTAssertNil(ChatFoldPlacement.resolve(fold: .vertical(minX: 455.5, maxX: 495.5), canvasHeight: 924,
                                               composerHeight: 70, footerHeight: 20))
        XCTAssertNil(ChatFoldPlacement.resolve(fold: nil, canvasHeight: 924, composerHeight: 70, footerHeight: 20))
        XCTAssertNil(ChatFoldPlacement.resolve(fold: .horizontal(minY: 455.5, maxY: 495.5), canvasHeight: 951,
                                               composerHeight: 0, footerHeight: 0))
    }
}
