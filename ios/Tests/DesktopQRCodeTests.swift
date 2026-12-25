import XCTest
@testable import CoveyChatCore

final class DesktopQRCodeTests: XCTestCase {
    func testOnlyACompleteCoveySignInCodeIsAccepted() {
        let token = String(repeating: "0a", count: 32)
        XCTAssertEqual(DesktopQRCode.token(from: "tora://desktop-login/" + token), token)
        for payload in ["", token, "https://desktop-login/" + token, "tora://desktop-login/", "tora://desktop-login/" + token + "0",
                        "tora://desktop-login/" + token.uppercased(), "tora://desktop-login/" + String(token.dropLast()) + "g",
                        " tora://desktop-login/" + token] {
            XCTAssertNil(DesktopQRCode.token(from: payload), payload)
        }
    }
}
