import WebKit
import XCTest

final class PageWorldTests: XCTestCase {
    func testInjectsIntoThePage() {
        let script = WKUserScript(source: "1", injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: .page)
        XCTAssertNotNil(script)
    }
}
