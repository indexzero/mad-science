import WebKit
import XCTest
@testable import A11yHarnessKit

final class FixerEventValidatorTests: XCTestCase {
    private func applied() -> [String: Any] {
        [
            "v": 1, "kind": "applied", "t": 12.5,
            "origin": "http://127.0.0.1:41731", "path": "/odds-cell.html",
            "ruleId": "fixture-odds-cell", "matchCount": 1,
            "attrs": ["role", "aria-label", "tabindex"],
        ]
    }

    private func rejection(_ body: Any, frameOrigin: String? = nil) -> FixerEventRejection? {
        if case .failure(let rejection) = FixerEventValidator.validate(body, frameOrigin: frameOrigin) {
            return rejection
        }
        return nil
    }

    func testAcceptsAValidAppliedEvent() throws {
        let event = try FixerEventValidator.validate(
            applied(), frameOrigin: "http://127.0.0.1:41731").get()
        XCTAssertEqual(event.kind, .applied)
        XCTAssertEqual(event.ruleId, "fixture-odds-cell")
        XCTAssertEqual(event.attrs, ["role", "aria-label", "tabindex"])
    }

    func testAcceptsAReadyEventWithBrowserAndBuild() throws {
        let hash = String(repeating: "a", count: 64)
        let body: [String: Any] = [
            "v": 1, "kind": "ready", "t": 0,
            "origin": "http://127.0.0.1:41731", "path": "/",
            "adapter": "wkwebview",
            "browser": ["product": "WKWebView", "version": "27.2", "engine": "WebKit"],
            "build": ["coreHash": hash, "rulesHash": hash],
        ]
        let event = try FixerEventValidator.validate(body, frameOrigin: nil).get()
        XCTAssertEqual(event.build?.coreHash, hash)
        XCTAssertEqual(event.browser?.engine, "WebKit")
    }

    func testRejectsNonObjects() {
        XCTAssertEqual(rejection("applied"), .notAnObject)
        XCTAssertEqual(rejection(["applied"]), .notAnObject)
    }

    func testRejectsUnknownTopLevelKey() {
        var body = applied()
        body["text"] = "Balance: $1,204.11"
        XCTAssertEqual(rejection(body), .unknownKey("text"))
    }

    func testUnknownKeyNameIsBoundedAndSanitized() {
        var body = applied()
        let key = "secret token=abc123 " + String(repeating: "z", count: 200)
        body[key] = 1
        guard case .unknownKey(let name)? = rejection(body) else {
            return XCTFail("expected an unknown key rejection")
        }
        XCTAssertLessThanOrEqual(name.count, 24)
        XCTAssertFalse(name.contains(" "))
        XCTAssertFalse(name.contains("="))
    }

    func testRejectsUnknownKindReasonAndAttribute() {
        var body = applied()
        body["kind"] = "exfiltrate"
        XCTAssertEqual(rejection(body), .unknownValue("kind"))

        body = applied()
        body["reason"] = "because"
        XCTAssertEqual(rejection(body), .unknownValue("reason"))

        body = applied()
        body["attrs"] = ["role", "style"]
        XCTAssertEqual(rejection(body), .unknownValue("attrs"))
    }

    func testRejectsWrongTypes() {
        var body = applied()
        body["matchCount"] = "1"
        XCTAssertEqual(rejection(body), .wrongType("matchCount"))

        body = applied()
        body["v"] = true
        XCTAssertEqual(rejection(body), .wrongType("v"))

        body = applied()
        body["t"] = "now"
        XCTAssertEqual(rejection(body), .wrongType("t"))

        body = applied()
        body["matchCount"] = 1.5
        XCTAssertEqual(rejection(body), .wrongType("matchCount"))
    }

    func testRejectsMissingRequiredFields() {
        for key in ["v", "kind", "t", "origin", "path"] {
            var body = applied()
            body.removeValue(forKey: key)
            XCTAssertEqual(rejection(body), .missing(key), key)
        }
    }

    func testRejectsOversizedStringsAndLists() {
        var body = applied()
        body["path"] = "/" + String(repeating: "a", count: 300)
        XCTAssertEqual(rejection(body), .tooLong("path"))

        body = applied()
        body["attrs"] = Array(repeating: "role", count: 17)
        XCTAssertEqual(rejection(body), .outOfRange("attrs"))
    }

    func testRejectsQueryStringsAndFragments() {
        var body = applied()
        body["path"] = "/odds-cell.html?token=abc123"
        XCTAssertEqual(rejection(body), .malformed("path"))

        body = applied()
        body["path"] = "/odds-cell.html#section"
        XCTAssertEqual(rejection(body), .malformed("path"))

        body = applied()
        body["resource"] = [
            "origin": "http://127.0.0.1:41731",
            "pathname": "/api/slip/add?session=abc", "initiatorType": "fetch",
        ]
        XCTAssertEqual(rejection(body), .malformed("resource.pathname"))
    }

    func testRejectsOriginsThatAreNotOrigins() {
        for origin in [
            "http://user:pass@127.0.0.1:41731", "http://127.0.0.1:41731/path",
            "javascript:alert(1)", "file:///etc/passwd", "127.0.0.1",
        ] {
            var body = applied()
            body["origin"] = origin
            XCTAssertEqual(rejection(body), .malformed("origin"), origin)
        }
    }

    func testRejectsAnOriginThatIsNotTheSendingFrame() {
        XCTAssertEqual(
            rejection(applied(), frameOrigin: "https://example.com"), .originMismatch)
    }

    func testRejectsExtraKeysInsideNestedObjects() {
        var body = applied()
        body["resource"] = [
            "origin": "http://127.0.0.1:41731", "pathname": "/api/slip/add",
            "initiatorType": "fetch", "body": "{\"stake\":50}",
        ]
        XCTAssertEqual(rejection(body), .unknownKey("resource.body"))
    }

    func testRejectsMalformedIdentifiersAndHashes() {
        var body = applied()
        body["ruleId"] = "rule with spaces"
        XCTAssertEqual(rejection(body), .malformed("ruleId"))

        body = applied()
        body["hash"] = "not-hex"
        XCTAssertEqual(rejection(body), .malformed("hash"))
    }
}

final class NavigationPolicyTests: XCTestCase {
    func testAllowsHttpsAndLoopbackHttp() {
        XCTAssertEqual(
            NavigationPolicy.decision(for: URL(string: "https://example.com/a"), isMainFrame: true),
            .allow)
        XCTAssertEqual(
            NavigationPolicy.decision(for: URL(string: "http://127.0.0.1:41731/"), isMainFrame: true),
            .allow)
        XCTAssertEqual(
            NavigationPolicy.decision(for: URL(string: "http://localhost:41731/"), isMainFrame: true),
            .allow)
        XCTAssertEqual(
            NavigationPolicy.decision(for: URL(string: "about:blank"), isMainFrame: true),
            .allow)
    }

    func testRefusesFileAndOtherSchemes() {
        for text in [
            "file:///etc/passwd", "file:///Users/me/secret.html", "javascript:alert(1)",
            "http://example.com/", "http://127.0.0.1.evil.example/", "ftp://example.com/",
            "data:text/html,<p>hi</p>", "blob:https://example.com/1", "about:config",
        ] {
            let decision = NavigationPolicy.decision(for: URL(string: text), isMainFrame: true)
            if case .allow = decision { XCTFail("\(text) must be refused in the main frame") }
        }
        XCTAssertNotEqual(NavigationPolicy.decision(for: nil, isMainFrame: true), .allow)
    }

    func testSubframesMayUseDataAndBlob() {
        XCTAssertEqual(
            NavigationPolicy.decision(for: URL(string: "data:text/html,x"), isMainFrame: false),
            .allow)
        if case .allow = NavigationPolicy.decision(
            for: URL(string: "file:///etc/passwd"), isMainFrame: false)
        {
            XCTFail("file: must be refused in subframes too")
        }
    }

    func testNormalizesAddressText() {
        XCTAssertEqual(
            NavigationPolicy.normalizeAddress("example.com/a")?.absoluteString,
            "https://example.com/a")
        XCTAssertEqual(
            NavigationPolicy.normalizeAddress(" 127.0.0.1:41731/odds-cell.html ")?.absoluteString,
            "http://127.0.0.1:41731/odds-cell.html")
        XCTAssertEqual(
            NavigationPolicy.normalizeAddress("localhost:41731")?.absoluteString,
            "http://localhost:41731")
        XCTAssertEqual(
            NavigationPolicy.normalizeAddress("https://example.com")?.absoluteString,
            "https://example.com")
        XCTAssertNil(NavigationPolicy.normalizeAddress(""))
        XCTAssertNil(NavigationPolicy.normalizeAddress("two words"))
    }
}

final class HarnessPathsAndBundleTests: XCTestCase {
    private var root: URL!

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory
            .appendingPathComponent("a11y-harness-tests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(
            at: root.appendingPathComponent("core/dist/userscripts"),
            withIntermediateDirectories: true)
        try Data("name: A11yHarness\n".utf8).write(to: root.appendingPathComponent("project.yml"))
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    private func writeBuild(
        core: String = "(()=>{})();",
        coreHashOverride: String? = nil,
        script: String? = "(()=>{/* promo */})();",
        eventHash: Any? = nil
    ) throws {
        let coreData = Data(core.utf8)
        try coreData.write(to: root.appendingPathComponent("core/dist/fixer.iife.js"))
        var bootstrap: [String: Any] = [
            "bundle": ["version": 1, "rules": [["id": "r1"], ["id": "r2"]]],
            "allowlist": ["version": 1, "origins": ["http://127.0.0.1:41731"]],
            "build": [
                "coreHash": coreHashOverride ?? FixerBundle.sha256Hex(coreData),
                "rulesHash": String(repeating: "b", count: 64),
            ],
        ]
        if let script {
            let scriptData = Data(script.utf8)
            try scriptData.write(
                to: root.appendingPathComponent("core/dist/userscripts/fixture-promo-focus.iife.js"))
            var entry: [String: Any] = [
                "id": "fixture-promo-focus",
                "hash": FixerBundle.sha256Hex(scriptData),
                "runAt": "document_idle",
            ]
            if let eventHash { entry["eventHash"] = eventHash }
            bootstrap["userscripts"] = [entry]
        }
        try JSONSerialization.data(withJSONObject: bootstrap)
            .write(to: root.appendingPathComponent("core/dist/bootstrap.json"))
    }

    func testResolvesRootFromArgumentEnvironmentAndAncestors() {
        let bundle = root.appendingPathComponent("var/DerivedData/Build/Products/Debug/A11yHarness.app")
        XCTAssertEqual(
            HarnessPaths.resolve(
                arguments: ["app", "--root", root.path], environment: [:],
                bundleURL: URL(fileURLWithPath: "/Applications/Other.app"))?.root.path,
            root.standardizedFileURL.path)
        XCTAssertEqual(
            HarnessPaths.resolve(
                arguments: ["app"], environment: ["A11Y_HARNESS_ROOT": root.path],
                bundleURL: URL(fileURLWithPath: "/Applications/Other.app"))?.root.path,
            root.standardizedFileURL.path)
        XCTAssertEqual(
            HarnessPaths.resolve(arguments: ["app"], environment: [:], bundleURL: bundle)?.root.path,
            root.standardizedFileURL.path)
        XCTAssertNil(
            HarnessPaths.resolve(
                arguments: ["app", "--root", "/nonexistent-a11y-root"], environment: [:],
                bundleURL: bundle))
    }

    func testLoadsCoreRulesAndUserScripts() throws {
        try writeBuild()
        let bundle = try FixerBundle.load(paths: HarnessPaths(root: root))
        XCTAssertEqual(bundle.ruleCount, 2)
        XCTAssertEqual(bundle.allowlistedOrigins, ["http://127.0.0.1:41731"])
        XCTAssertEqual(bundle.userScripts.map(\.id), ["fixture-promo-focus"])
        XCTAssertEqual(bundle.userScripts.first?.runAt, .documentIdle)
        XCTAssertTrue(bundle.bootstrapSource.hasPrefix("globalThis.__A11Y_FIXER_BOOTSTRAP__ = {"))
        XCTAssertTrue(bundle.bootstrapSource.contains("\"adapter\":\"wkwebview\""))
    }

    func testUserScriptsCanBeLeftOut() throws {
        try writeBuild()
        let bundle = try FixerBundle.load(paths: HarnessPaths(root: root), includeUserScripts: false)
        XCTAssertTrue(bundle.userScripts.isEmpty)
    }

    func testRefusesACoreThatDoesNotMatchItsRecordedHash() throws {
        try writeBuild(coreHashOverride: String(repeating: "0", count: 64))
        XCTAssertThrowsError(try FixerBundle.load(paths: HarnessPaths(root: root))) { error in
            XCTAssertEqual(
                error as? FixerBundle.LoadError, .hashMismatch("core/dist/fixer.iife.js"))
        }
    }

    func testRefusesATamperedUserScript() throws {
        try writeBuild()
        try Data("(()=>{ evil() })();".utf8).write(
            to: root.appendingPathComponent("core/dist/userscripts/fixture-promo-focus.iife.js"))
        XCTAssertThrowsError(try FixerBundle.load(paths: HarnessPaths(root: root))) { error in
            XCTAssertEqual(
                error as? FixerBundle.LoadError,
                .hashMismatch("core/dist/userscripts/fixture-promo-focus.iife.js"))
        }
    }

    /// A user script stamped the way the core build stamps one: hashed with
    /// 64 zeros where the digest goes, then given the digest.
    private func stampedScript() -> (text: String, digest: String) {
        let zeros = String(repeating: "0", count: 64)
        let unstamped = "(()=>{ const definition = { id: \"fixture-promo-focus\", hash: \"\(zeros)\" }; })();\n"
        let digest = FixerBundle.sha256Hex(Data(unstamped.utf8))
        return (unstamped.replacingOccurrences(of: zeros, with: digest), digest)
    }

    // One user script used to have two hashes in two files: its events carried
    // the digest it embeds, and the bootstrap file only the SHA-256 of the
    // file, so this host could not match an event to a script it had loaded.
    func testReadsTheEventHashTheBootstrapFilePinsForAUserScript() throws {
        let stamped = stampedScript()
        try writeBuild(script: stamped.text, eventHash: stamped.digest)
        let script = try XCTUnwrap(
            try FixerBundle.load(paths: HarnessPaths(root: root)).userScripts.first)
        XCTAssertEqual(script.eventHash, stamped.digest)
        XCTAssertEqual(script.hash, FixerBundle.sha256Hex(Data(stamped.text.utf8)))
        XCTAssertNotEqual(script.eventHash, script.hash)
        XCTAssertEqual(FixerBundle.digestCarried(by: stamped.text), stamped.digest)
    }

    // D-011 N5: a file edited after the build, with every record updated to
    // its new SHA-256, used to load with that SHA-256 as its event hash, a
    // value the script never reports.
    func testRefusesTheSHA256OfAFileThatCarriesNoDigestAsTheEventHash() throws {
        let plain = "(()=>{/* promo */})();"
        XCTAssertNil(FixerBundle.digestCarried(by: plain))
        let fileHash = FixerBundle.sha256Hex(Data(plain.utf8))
        let edited = stampedScript().text + "// edited after the build\n"
        XCTAssertNil(FixerBundle.digestCarried(by: edited))
        let editedHash = FixerBundle.sha256Hex(Data(edited.utf8))
        for (script, eventHash) in [(plain, fileHash), (edited, editedHash)] {
            try writeBuild(script: script, eventHash: eventHash)
            XCTAssertThrowsError(try FixerBundle.load(paths: HarnessPaths(root: root))) { error in
                XCTAssertEqual(
                    error as? FixerBundle.LoadError,
                    .hashMismatch("core/dist/userscripts/fixture-promo-focus.iife.js eventHash"))
            }
        }
    }

    func testABootstrapFileWithoutTheKeyLoadsWithNoEventHash() throws {
        try writeBuild()
        let script = try XCTUnwrap(
            try FixerBundle.load(paths: HarnessPaths(root: root)).userScripts.first)
        XCTAssertNil(script.eventHash)
    }

    func testRefusesAnEventHashThePackagedFileDoesNotCarry() throws {
        let stamped = stampedScript()
        let fileHash = FixerBundle.sha256Hex(Data(stamped.text.utf8))
        // The SHA-256 of a stamped file is not what its events carry, and
        // neither is any other digest.
        for wrong in [fileHash, String(repeating: "c", count: 64)] {
            try writeBuild(script: stamped.text, eventHash: wrong)
            XCTAssertThrowsError(try FixerBundle.load(paths: HarnessPaths(root: root))) { error in
                XCTAssertEqual(
                    error as? FixerBundle.LoadError,
                    .hashMismatch("core/dist/userscripts/fixture-promo-focus.iife.js eventHash"))
            }
        }
        // A digest pinned for a file that carries none.
        try writeBuild(eventHash: stamped.digest)
        XCTAssertThrowsError(try FixerBundle.load(paths: HarnessPaths(root: root))) { error in
            XCTAssertEqual(
                error as? FixerBundle.LoadError,
                .hashMismatch("core/dist/userscripts/fixture-promo-focus.iife.js eventHash"))
        }
        // A file that only mentions a digest, or mentions its own twice, carries none.
        XCTAssertNil(FixerBundle.digestCarried(by: "const hash = \"\(stamped.digest)\";\n"))
        XCTAssertNil(FixerBundle.digestCarried(by: stamped.text + "// \(stamped.digest)\n"))
    }

    func testRefusesAnEventHashThatIsNotASha256() throws {
        let malformed: [Any] = ["abc", String(repeating: "C", count: 64), 42, NSNull(), ""]
        for value in malformed {
            try writeBuild(eventHash: value)
            XCTAssertThrowsError(try FixerBundle.load(paths: HarnessPaths(root: root))) { error in
                XCTAssertEqual(
                    error as? FixerBundle.LoadError,
                    .malformed("core/dist/bootstrap.json userscripts"))
            }
        }
    }

    func testReportsMissingBuildOutput() {
        XCTAssertThrowsError(try FixerBundle.load(paths: HarnessPaths(root: root))) { error in
            XCTAssertEqual(error as? FixerBundle.LoadError, .missing("core/dist/fixer.iife.js"))
        }
    }

    @MainActor
    func testConfigurationInjectsOnlyAtDocumentStartForCoreAndKeepsDefaultUserAgent() throws {
        try writeBuild()
        let bundle = try FixerBundle.load(paths: HarnessPaths(root: root))
        let host = FixerHost(sink: nil)
        let configuration = WebViewFactory.makeConfiguration(bundle: bundle, messageHandler: host)
        let scripts = configuration.userContentController.userScripts

        XCTAssertEqual(scripts.count, 3)
        XCTAssertEqual(scripts[0].injectionTime, .atDocumentStart)
        XCTAssertEqual(scripts[1].injectionTime, .atDocumentStart)
        XCTAssertEqual(scripts[2].injectionTime, .atDocumentEnd)
        XCTAssertTrue(scripts[2].isForMainFrameOnly)
        XCTAssertEqual(scripts[1].source, bundle.coreSource)
        XCTAssertTrue(configuration.websiteDataStore.isPersistent)
        XCTAssertNil(configuration.applicationNameForUserAgent.flatMap { $0.isEmpty ? nil : $0 }
            .flatMap { $0.contains("Safari") ? $0 : nil })
        XCTAssertEqual(WebViewFactory.contentWorld.name, "a11y-fixer")

        WebViewFactory.install(bundle: nil, into: configuration.userContentController)
        XCTAssertTrue(configuration.userContentController.userScripts.isEmpty)
    }
}

final class FixerHostAndTelemetryTests: XCTestCase {
    private var file: URL!

    override func setUp() {
        file = FileManager.default.temporaryDirectory
            .appendingPathComponent("a11y-telemetry-\(UUID().uuidString)/fixer-events.jsonl")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
    }

    @MainActor
    func testAcceptedEventsAreWrittenAndRejectedEventsAreNot() throws {
        let host = FixerHost(sink: TelemetrySink(fileURL: file))
        var accepted: [FixerEvent] = []
        var rejected: [FixerEventRejection] = []
        host.onEvent = { accepted.append($0) }
        host.onRejection = { rejected.append($0) }

        host.handle(
            body: [
                "v": 1, "kind": "applied", "t": 3,
                "origin": "http://127.0.0.1:41731", "path": "/odds-cell.html",
                "ruleId": "fixture-odds-cell", "attrs": ["role"],
            ] as [String: Any],
            frameOrigin: "http://127.0.0.1:41731")

        // Canaries: a cookie, a token query string, a form value, page text.
        host.handle(
            body: [
                "v": 1, "kind": "applied", "t": 4,
                "origin": "http://127.0.0.1:41731",
                "path": "/odds-cell.html?token=CANARY_QUERY",
                "ruleId": "fixture-odds-cell",
            ] as [String: Any],
            frameOrigin: "http://127.0.0.1:41731")
        host.handle(
            body: [
                "v": 1, "kind": "applied", "t": 5,
                "origin": "http://127.0.0.1:41731", "path": "/odds-cell.html",
                "cookie": "session=CANARY_COOKIE", "value": "CANARY_FORM_VALUE",
                "text": "CANARY_PAGE_TEXT",
            ] as [String: Any],
            frameOrigin: "http://127.0.0.1:41731")
        host.handle(
            body: [
                "v": 1, "kind": "ready", "t": 6,
                "origin": "http://127.0.0.1:41731", "path": "/", "adapter": "webextension",
            ] as [String: Any],
            frameOrigin: "http://127.0.0.1:41731")

        XCTAssertEqual(accepted.count, 1)
        XCTAssertEqual(rejected.count, 3)
        XCTAssertEqual(host.acceptedCount, 1)
        XCTAssertEqual(host.rejectedCount, 3)

        let log = try String(contentsOf: file, encoding: .utf8)
        XCTAssertEqual(log.split(separator: "\n").count, 1)
        XCTAssertTrue(log.contains("\"ruleId\":\"fixture-odds-cell\""))
        for canary in ["CANARY_QUERY", "CANARY_COOKIE", "CANARY_FORM_VALUE", "CANARY_PAGE_TEXT"] {
            XCTAssertFalse(log.contains(canary), canary)
        }
    }

    func testSinkAppendsOneLinePerEvent() throws {
        let sink = TelemetrySink(fileURL: file)
        let body: [String: Any] = [
            "v": 1, "kind": "drift", "t": 1, "origin": "http://127.0.0.1:41731",
            "path": "/drift.html", "ruleId": "fixture-drift", "matchCount": 2,
            "reason": "count-mismatch",
        ]
        let event = try FixerEventValidator.validate(body, frameOrigin: nil).get()
        XCTAssertTrue(sink.append(event))
        XCTAssertTrue(sink.append(event))
        let lines = try String(contentsOf: file, encoding: .utf8).split(separator: "\n")
        XCTAssertEqual(lines.count, 2)
        let decoded = try JSONDecoder().decode(FixerEvent.self, from: Data(lines[0].utf8))
        XCTAssertEqual(decoded, event)
    }
}
