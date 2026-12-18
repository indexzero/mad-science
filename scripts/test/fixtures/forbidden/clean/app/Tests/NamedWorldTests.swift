import WebKit
import XCTest

final class NamedWorldTests: XCTestCase {
    @MainActor
    func testKeepsTheDefaultUserAgentAndStaysOutOfThePageWorld() {
        let configuration = WKWebViewConfiguration()
        XCTAssertNil(configuration.applicationNameForUserAgent)
        let world = WKContentWorld.world(name: "a11y-fixer")
        XCTAssertNotEqual(world, WKContentWorld.page)
        XCTAssertFalse(world == .page)
    }
}
