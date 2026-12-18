import XCTest

final class TabTitleTests: XCTestCase {
    func testTitleScript() {
        let script = "tell application \"Safari\" to do JavaScript \"1\" in document 1"
        XCTAssertFalse(script.isEmpty)
    }
}
