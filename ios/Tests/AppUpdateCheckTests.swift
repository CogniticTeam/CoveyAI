import Foundation
import XCTest
@testable import CoveyChatCore

final class AppUpdateCheckTests: XCTestCase {
    func testVersionsCompareNumerically() throws {
        XCTAssertEqual(AppVersion("1.1"), AppVersion("1.1.0"))
        XCTAssertLessThan(try XCTUnwrap(AppVersion("1.9")), try XCTUnwrap(AppVersion("1.10")))
        XCTAssertLessThan(try XCTUnwrap(AppVersion("1.1")), try XCTUnwrap(AppVersion("1.1.1")))
        XCTAssertGreaterThan(try XCTUnwrap(AppVersion("2.0")), try XCTUnwrap(AppVersion("1.99.99")))
        for bad in ["", "v1.2", "1..2", "1.2.", "1.2.3.4.5", "1.-2", "１.２"] { XCTAssertNil(AppVersion(bad), bad) }
    }

    func testAnnouncesOnlyAVersionThisDeviceCanInstall() throws {
        let store = AppStoreRelease(version: "1.1.6", trackID: 6835101484, minimumSystem: "18.0")
        let update = try XCTUnwrap(AppUpdate(installed: "1.1.5", system: "18.0", release: store))
        XCTAssertEqual(update.version, "1.1.6")
        XCTAssertEqual(update.storeURL.absoluteString, "itms-apps://apps.apple.com/app/id6835101484")
        XCTAssertNil(AppUpdate(installed: "1.1.6", system: "18.0", release: store), "已是最新")
        XCTAssertNil(AppUpdate(installed: "1.1.7", system: "18.0", release: store), "TestFlight/审核版本高于商店版本")
        XCTAssertNil(AppUpdate(installed: "1.1.5", system: "17.6.1", release: store), "系统太旧，装不了")
        XCTAssertNil(AppUpdate(installed: "1.1.5", system: "18.0", release: nil))
        XCTAssertNil(AppUpdate(installed: nil, system: "18.0", release: store))
    }

    func testReadsTheRegionsStoreFirstThenTheUSStore() async {
        let checker = AppUpdateChecker(bundleID: "com.cogniticteam.tora", region: "SG") { request in
            let url = request.url!.absoluteString
            XCTAssertTrue(url.hasPrefix("https://itunes.apple.com/lookup?bundleId=com.cogniticteam.tora"), "只问 App Store")
            if url.contains("country=sg") { return Self.response(#"{"resultCount":0,"results":[]}"#, url: request.url!) }
            return Self.response(#"{"resultCount":1,"results":[{"version":"1.1.6","trackId":6835101484,"bundleId":"com.cogniticteam.tora","minimumOsVersion":"18.0"}]}"#, url: request.url!)
        }
        let release = await checker.latestRelease()
        XCTAssertEqual(release, AppStoreRelease(version: "1.1.6", trackID: 6835101484, minimumSystem: "18.0"))
    }

    func testOfflineOrBrokenAnswersSayNothing() async {
        let offline = AppUpdateChecker(region: "US") { _ in throw URLError(.notConnectedToInternet) }
        let broken = AppUpdateChecker(region: "US") { Self.response("{}", url: $0.url!, status: 500) }
        let first = await offline.latestRelease(), second = await broken.latestRelease()
        XCTAssertNil(first); XCTAssertNil(second)
    }

    private static func response(_ body: String, url: URL, status: Int = 200) -> (Data, URLResponse) {
        (Data(body.utf8), HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!)
    }
}
