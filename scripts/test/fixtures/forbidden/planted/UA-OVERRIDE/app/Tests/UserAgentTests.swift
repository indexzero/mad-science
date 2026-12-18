import WebKit
import XCTest

final class UserAgentTests: XCTestCase {
    func testReadingTheDefaultIsAllowed() {
        let configuration = WKWebViewConfiguration()
        XCTAssertNil(configuration.applicationNameForUserAgent)
    }

    func testWritingItIsNot() {
        let configuration = WKWebViewConfiguration()
        configuration.applicationNameForUserAgent = "Safari"
    }
}
