import XCTest
@testable import A11yProbeKit

final class BrowserInventoryTests: XCTestCase {
    private var directory: URL!

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("a11y-probe-tests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: directory)
    }

    private func makeApp(_ name: String, bundleID: String, version: String?) throws -> String {
        let app = directory.appendingPathComponent(name)
        try FileManager.default.createDirectory(
            at: app.appendingPathComponent("Contents"), withIntermediateDirectories: true)
        var info: [String: Any] = ["CFBundleIdentifier": bundleID, "CFBundleVersion": "1.2.3"]
        if let version { info["CFBundleShortVersionString"] = version }
        try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0)
            .write(to: app.appendingPathComponent("Contents/Info.plist"))
        return app.path
    }

    func testReadsExactVersionAndBundleID() throws {
        let path = try makeApp("Safari.app", bundleID: "com.apple.Safari", version: "27.2")
        let browser = BrowserInventory.read(
            .init(product: .safari, engine: "WebKit", expectedBundleID: "com.apple.Safari", path: path))
        XCTAssertEqual(browser?.version, "27.2")
        XCTAssertEqual(browser?.build, "1.2.3")
        XCTAssertEqual(browser?.engine, "WebKit")
    }

    func testABundleWithTheWrongIdentityIsNotThatBrowser() throws {
        let path = try makeApp("Google Chrome.app", bundleID: "org.chromium.Chromium", version: "159.0")
        XCTAssertNil(
            BrowserInventory.read(
                .init(product: .chrome, engine: "Blink", expectedBundleID: "com.google.Chrome", path: path)))
    }

    func testAMissingOrVersionlessBundleIsAbsent() throws {
        let versionless = try makeApp("Safari.app", bundleID: "com.apple.Safari", version: nil)
        XCTAssertNil(
            BrowserInventory.read(
                .init(product: .safari, engine: "WebKit", expectedBundleID: "com.apple.Safari", path: versionless)))
        XCTAssertNil(
            BrowserInventory.read(
                .init(
                    product: .safari, engine: "WebKit", expectedBundleID: "com.apple.Safari",
                    path: directory.appendingPathComponent("Nope.app").path)))
    }
}
