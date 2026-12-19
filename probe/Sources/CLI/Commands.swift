import A11yProbeKit
import AppKit
import ApplicationServices
import AXorcist
import Foundation

// MARK: Arguments

struct Arguments {
    static let flagNames: Set<String> = ["--include-values", "--option-tab", "--no-wait"]

    let command: String
    private var values: [String: [String]] = [:]
    private var flags: Set<String> = []

    init(_ argv: [String]) throws {
        guard let first = argv.first else { throw ProbeError.usage("missing command") }
        command = first
        var index = 1
        while index < argv.count {
            let token = argv[index]
            guard token.hasPrefix("--") else {
                throw ProbeError.usage("unexpected argument \(token)")
            }
            if Self.flagNames.contains(token) {
                flags.insert(token)
                index += 1
                continue
            }
            guard index + 1 < argv.count else { throw ProbeError.usage("\(token) needs a value") }
            values[token, default: []].append(argv[index + 1])
            index += 2
        }
    }

    func string(_ name: String) -> String? { values[name]?.last }

    func list(_ name: String) -> [String] {
        (values[name] ?? []).flatMap { $0.split(separator: ",").map(String.init) }
    }

    func require(_ name: String) throws -> String {
        guard let value = string(name), !value.isEmpty else {
            throw ProbeError.usage("\(name) is required")
        }
        return value
    }

    func int(_ name: String) -> Int? { string(name).flatMap { Int($0) } }

    func has(_ flag: String) -> Bool { flags.contains(flag) }
}

// MARK: Selecting one element

struct NodeSelector {
    var domID: String?
    var role: String?
    var name: String?
    /// A DOM class the element carries. A live page's controls often have no
    /// id and repeat their names, so a class plus a position picks one.
    var domClass: String?
    /// Zero-based position among the class matches, in document order.
    var index: Int?

    init(_ arguments: Arguments) throws {
        domID = arguments.string("--dom-id")
        role = arguments.string("--role")
        name = arguments.string("--name")
        domClass = arguments.string("--dom-class")
        index = arguments.int("--index")
        guard domID != nil || (role != nil && name != nil) || domClass != nil else {
            throw ProbeError.usage(
                "select an element with --dom-id, with --role and --name, or with --dom-class and --index")
        }
        if domClass != nil, index == nil, role == nil {
            throw ProbeError.usage("--dom-class needs --index unless --role and --name narrow it to one")
        }
    }

    func matches(_ node: AXNode) -> Bool {
        if let domID { return node.domIdentifier == domID }
        if let domClass {
            guard node.domClasses?.contains(domClass) == true else { return false }
            if let role, node.role != role { return false }
            if let name, !(node.name == name || node.text == name) { return false }
            return true
        }
        guard let role, let name else { return false }
        return node.role == role && (node.name == name || node.text == name)
    }

    /// Narrows the matches to the one this selector means, or nil when it
    /// does not mean exactly one.
    func pick<T>(_ matches: [T]) -> T? {
        if let index {
            return matches.indices.contains(index) ? matches[index] : nil
        }
        return matches.count == 1 ? matches.first : nil
    }
}

// MARK: Session

/// One pinned target: an exact application, process, window, and web area
/// showing an allowed origin.
@MainActor
struct ProbeSession {
    static let systemUIAgents: Set<String> = [
        "com.apple.coreservices.uiagent", "com.apple.SecurityAgent",
        "com.apple.UserNotificationCenter", "com.apple.accessibility.universalAccessAuthWarn",
    ]

    let pin: TargetPin
    let app: AXUIElement
    let window: AXUIElement
    let webArea: AXUIElement
    let webAreaURL: String
    let accessibilityRequest: String?

    /// A loopback origin is a local fixture. Anything else is a live subject
    /// and gets the full live policy. This is derived from the page, never
    /// from a flag.
    var isLive: Bool { !Origin.isLoopbackFixture(webAreaURL) }

    static func open(_ arguments: Arguments) throws -> ProbeSession {
        guard AXIsProcessTrusted() else {
            throw ProbeError.notPermitted("Accessibility is not granted to this process context")
        }
        let bundleID = try arguments.require("--bundle")
        let requested = arguments.list("--origin")
        let origins = requested.compactMap { Origin.of($0) }
        guard !origins.isEmpty, origins.count == requested.count else {
            throw ProbeError.usage("--origin must list one or more exact http(s) origins")
        }

        var running = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
            .filter { !$0.isTerminated }
        if let pid = arguments.int("--pid") {
            running = running.filter { Int($0.processIdentifier) == pid }
        }
        guard running.count == 1, let process = running.first else {
            throw ProbeError.target(
                running.isEmpty
                    ? "\(bundleID) is not running"
                    : "\(running.count) instances of \(bundleID) are running; pass --pid")
        }
        let pid = process.processIdentifier
        let app = AXBridge.applicationElement(pid: pid, bundleID: bundleID)
        let request = AXBridge.requestWebAccessibility(app: app, bundleID: bundleID)

        let wantedWindow = arguments.int("--window")
        var candidates: [WindowFacts] = []
        // Chromium builds its tree some seconds after the first request.
        let deadline = Date().addingTimeInterval(request != nil || !AXBridge.lastAccessibilityRequestCodes.isEmpty ? 12 : 5)
        repeat {
            candidates = AXBridge.windows(of: app).map { AXBridge.facts(for: $0) }.filter { facts in
                guard let origin = facts.origin, origins.contains(origin) else { return false }
                if let wantedWindow { return facts.windowID.map { Int($0) } == wantedWindow }
                return true
            }
            if !candidates.isEmpty { break }
            Thread.sleep(forTimeInterval: 0.4)
        } while Date() < deadline

        guard candidates.count == 1, let facts = candidates.first,
              let webArea = facts.webArea, let url = facts.webAreaURL, let windowID = facts.windowID
        else {
            throw ProbeError.target(
                candidates.isEmpty
                    ? "no window of \(bundleID) shows an allowed origin"
                    : "\(candidates.count) windows show an allowed origin; pass --window")
        }
        AXUIElementSetMessagingTimeout(webArea, AXBridge.messagingTimeout)
        // The pin holds the one origin the session opened on, not the whole
        // --origin list: a fixture session never turns into a live one.
        guard let opened = Origin.of(url) else { throw ProbeError.target("the web area shows no origin") }
        return ProbeSession(
            pin: TargetPin(bundleID: bundleID, pid: pid, windowID: windowID, allowedOrigins: [opened]),
            app: app, window: facts.element, webArea: webArea, webAreaURL: url,
            accessibilityRequest: request)
    }

    func observation() -> TargetObservation {
        let process = NSRunningApplication(processIdentifier: pin.pid)
        let frontmost = NSWorkspace.shared.frontmostApplication
        let match = AXBridge.windows(of: app).first { AXBridge.windowID($0) == pin.windowID }
        let url = match.flatMap { AXBridge.findWebArea(in: $0) }
            .flatMap { AXBridge.urlString(AXBridge.copy($0, "AXURL")) }
        let frontmostPID = AXBridge.frontmostPID()
        let frontmostBundle = frontmostPID.flatMap { NSRunningApplication(processIdentifier: $0)?.bundleIdentifier }
            ?? frontmost?.bundleIdentifier
        let systemUI = frontmostBundle.map { Self.systemUIAgents.contains($0) } ?? false
        return TargetObservation(
            pinnedProcessAlive: process != nil && process?.isTerminated == false,
            pinnedProcessBundleID: process?.bundleIdentifier,
            frontmostPID: frontmostPID,
            pinnedWindowPresent: match != nil,
            pinnedWindowIsFocused: AXBridge.focusedWindowID(app: app) == pin.windowID,
            webAreaURL: url,
            systemDialogPresent: systemUI || (match.map { AXBridge.hasSheet($0) } ?? false))
    }

    var pinJSON: [String: Any] {
        [
            "bundleID": pin.bundleID, "pid": Int(pin.pid), "windowID": Int(pin.windowID),
            "allowedOrigins": pin.allowedOrigins,
        ]
    }

    var pathname: String { URLComponents(string: webAreaURL)?.path ?? "" }
}

// MARK: Commands

@MainActor
enum ProbeCLI {
    struct Located {
        let node: AXNode
        let path: [Int]
        let element: AXUIElement
        let tree: AXNode
        /// The element read again by itself, after the capture.
        let fresh: AXNode
    }

    static func run(_ argv: [String]) -> Int32 {
        var result: [String: Any] = [:]
        var code: Int32 = 0
        do {
            let arguments = try Arguments(argv)
            result = try dispatch(arguments)
            result["command"] = arguments.command
            result["ok"] = true
        } catch let error as ProbeError {
            result = ["ok": false, "command": argv.first ?? "", "error": error.description, "errorKind": error.kind]
            switch error {
            case .usage: code = 64
            case .refused(let refusal):
                result["refusal"] = refusal.rawValue
                code = 2
            case .pin(let failure):
                result["pinFailure"] = failure.rawValue
                code = 2
            case .stopped, .condition, .state: code = 2
            case .notPermitted, .target, .failed: code = 1
            }
        } catch {
            result = ["ok": false, "command": argv.first ?? "", "error": "failed: \(error)", "errorKind": "failed"]
            code = 1
        }
        emit(result)
        return code
    }

    static func emit(_ object: [String: Any]) {
        let data = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data("{}".utf8)
        FileHandle.standardOutput.write(data)
        FileHandle.standardOutput.write(Data("\n".utf8))
    }

    static func dispatch(_ arguments: Arguments) throws -> [String: Any] {
        switch arguments.command {
        case "browsers": return browsers()
        case "diff": return try diff(arguments)
        case "judge": return try judge(arguments)
        case "targets": return try targets(arguments)
        case "observe": return try observe(arguments)
        case "locate": return try locate(arguments)
        case "focused": return try focused(arguments)
        case "arm": return try arm(arguments)
        case "disarm": return try disarm(arguments)
        case "press": return try press(arguments)
        case "click": return try click(arguments)
        case "tab-to": return try tabTo(arguments)
        case "key": return try key(arguments)
        case "type": return try type(arguments)
        default:
            throw ProbeError.usage(
                "unknown command \(arguments.command); expected browsers, targets, observe, locate, "
                    + "focused, diff, judge, arm, disarm, press, click, tab-to, key, or type")
        }
    }

    // MARK: Read-only commands

    /// What the action policy makes of a saved capture. It reads one file
    /// and touches no application. It prints counts and reasons only, never
    /// a name or any other page text, so its output may be kept anywhere.
    ///
    /// Each control is put through the same entry point an input command
    /// uses, as a `press` on a ready run: armed, fixture parity passed, the
    /// target in front on the declared path. A live capture is judged
    /// against the reviewed policy at its fixed place.
    static func judge(_ arguments: Arguments) throws -> [String: Any] {
        let path = try arguments.require("--capture")
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: path)),
              let document = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let treeObject = document["tree"],
              let treeData = try? JSONSerialization.data(withJSONObject: treeObject),
              let whole = try? JSONDecoder().decode(AXNode.self, from: treeData)
        else { throw ProbeError.failed("\(path) is not a capture written by observe") }
        let webArea = whole.role == "AXWebArea" ? whole : (whole.first { $0.role == "AXWebArea" }?.node ?? whole)
        let origin = (document["origin"] as? String) ?? webArea.url.flatMap(Origin.of) ?? ""
        let pagePath = (document["path"] as? String) ?? webArea.url.flatMap { URLComponents(string: $0)?.path } ?? "/"
        let openedURL = origin + pagePath
        let isLive = !Origin.isLoopbackFixture(openedURL)
        let subject = subjectLookup(origin: origin, isLive: isLive, arguments)
        let reading = PageReading.read(webArea, isLive: isLive, subject: subject.policy)

        let now = Date().timeIntervalSince1970
        var armed = RunState()
        armed.armedAt = now - 60
        let pin = TargetPin(bundleID: "judge", pid: 1, windowID: 1, allowedOrigins: [origin])
        let observation = TargetObservation(
            pinnedProcessAlive: true, pinnedProcessBundleID: "judge", frontmostPID: 1, pinnedWindowPresent: true,
            pinnedWindowIsFocused: true, webAreaURL: openedURL, systemDialogPresent: false)

        // Every pressable or editable node, under every class.
        let controls = webArea.all { $0.isInteractive || $0.isTextEntry }
        var byClass: [String: Any] = [:]
        for actionClass in LiveActionClass.allCases {
            var counts: [String: Int] = [:]
            var allowedClasses: [String: Int] = [:]
            for control in controls {
                let facts = ActionFacts(
                    command: .press, actionClass: actionClass, tree: webArea, path: control.path,
                    control: control.node, fresh: nil, openedURL: openedURL, expectedPath: pagePath,
                    subject: subject, parity: nil, state: .loaded(armed), observation: observation, pin: pin,
                    stopReason: nil, now: now)
                let authorization = ActionAuthorizer.authorize(facts, reading: reading)
                switch authorization.failure {
                case nil:
                    counts["allow", default: 0] += 1
                    let key = (control.node.domClasses ?? []).first { name in
                        subject.policy?.classes[actionClass.rawValue]?.contains(name) == true
                    } ?? "(not declared)"
                    allowedClasses[key, default: 0] += 1
                case .refused(let reason)?:
                    counts[reason.rawValue, default: 0] += 1
                case let other?:
                    counts[other.description, default: 0] += 1
                }
            }
            byClass[actionClass.rawValue] = ["decisions": counts, "allowedByDeclaredClass": allowedClasses]
        }

        var result: [String: Any] = [
            "capture": path,
            "origin": origin,
            "live": isLive,
            "subjectPolicy": subject.policy != nil,
            "nodes": webArea.nodeCount,
            "truncated": webArea.subtreeTruncated,
            "condition": reading.condition.report,
            "signedOut": isLive ? reading.signedOut.rawValue : "not-applicable",
            "controls": controls.count,
            "classes": byClass,
        ]
        if let hash = subject.sha256 { result["subjectPolicySHA256"] = hash }
        return result
    }

    /// Compares two saved captures through the narrow projection. It reads
    /// files only and touches no application. Every difference is listed;
    /// nothing is ignored or merged, and each side keeps its own label.
    static func diff(_ arguments: Arguments) throws -> [String: Any] {
        func load(_ flag: String) throws -> (label: String, tree: AXNode) {
            let path = try arguments.require(flag)
            guard let data = try? Data(contentsOf: URL(fileURLWithPath: path)),
                  let document = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let treeObject = document["tree"],
                  let treeData = try? JSONSerialization.data(withJSONObject: treeObject),
                  let tree = try? JSONDecoder().decode(AXNode.self, from: treeData)
            else { throw ProbeError.failed("\(path) is not a capture written by observe") }
            let browser = ((document["environment"] as? [String: Any])?["browser"] as? [String: Any])
            let label = [browser?["bundleID"] as? String, browser?["version"] as? String]
                .compactMap { $0 }.joined(separator: " ")
            return (label.isEmpty ? path : label, tree)
        }
        let left = try load("--left")
        let right = try load("--right")
        let comparison = SemanticProjection.compare(left.tree, right.tree)
        var byField: [String: Int] = [:]
        for difference in comparison.differences { byField[difference.field, default: 0] += 1 }
        let limit = max(0, min(arguments.int("--limit") ?? 200, 5000))
        let listed = comparison.differences.prefix(limit).map { difference -> [String: Any] in
            ["node": difference.node, "field": difference.field, "left": difference.left, "right": difference.right]
        }
        return [
            "projectionVersion": comparison.version,
            "left": left.label, "right": right.label,
            "leftNodes": comparison.leftNodes, "rightNodes": comparison.rightNodes,
            "leftGenericGroupsFolded": comparison.leftGenericGroups,
            "rightGenericGroupsFolded": comparison.rightGenericGroups,
            "equivalent": comparison.equivalent,
            "differenceCount": comparison.differences.count,
            "byField": byField,
            "differences": Array(listed),
            "onlyLeft": comparison.onlyLeft,
            "onlyRight": comparison.onlyRight,
            "truncatedList": comparison.differences.count > limit,
        ]
    }

    static func browsers() -> [String: Any] {
        let installed = BrowserInventory.installed().map { browser -> [String: Any] in
            [
                "product": browser.product.rawValue, "engine": browser.engine,
                "bundleID": browser.bundleID, "version": browser.version,
                "build": browser.build, "path": browser.path,
            ]
        }
        return ["browsers": installed]
    }

    /// Lists running instances and their windows by ID and origin only. No
    /// title or path is printed, so this never reveals what a page says.
    static func targets(_ arguments: Arguments) throws -> [String: Any] {
        guard AXIsProcessTrusted() else {
            throw ProbeError.notPermitted("Accessibility is not granted to this process context")
        }
        let bundleID = try arguments.require("--bundle")
        // With --pid only that instance is examined, so a dedicated test
        // instance can be inspected without reading a person's own windows.
        let wantedPID = arguments.int("--pid")
        var instances: [[String: Any]] = []
        for process in NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
        where !process.isTerminated {
            if let wantedPID, Int(process.processIdentifier) != wantedPID { continue }
            let app = AXBridge.applicationElement(pid: process.processIdentifier, bundleID: bundleID)
            let request = AXBridge.requestWebAccessibility(app: app, bundleID: bundleID)
            let windows = AXBridge.windows(of: app).map { window -> [String: Any] in
                let facts = AXBridge.facts(for: window)
                var entry: [String: Any] = ["hasWebArea": facts.webArea != nil]
                if let id = facts.windowID { entry["windowID"] = Int(id) }
                if let origin = facts.origin { entry["origin"] = origin }
                if wantedPID != nil {
                    // Structure only: role counts, never a name, title, or URL.
                    entry["roles"] = AXBridge.roleHistogram(window, maxNodes: 600)
                }
                return entry
            }
            var instance: [String: Any] = ["pid": Int(process.processIdentifier), "windows": windows]
            if let request { instance["accessibilityRequest"] = request }
            if !AXBridge.lastAccessibilityRequestCodes.isEmpty {
                instance["accessibilityRequestCodes"] = AXBridge.lastAccessibilityRequestCodes
            }
            instances.append(instance)
        }
        return ["bundleID": bundleID, "instances": instances]
    }

    static func observe(_ arguments: Arguments) throws -> [String: Any] {
        let session = try ProbeSession.open(arguments)
        var options = CaptureOptions()
        options.includeValues = arguments.has("--include-values")
        // A live page's control values and query strings are never kept.
        if let refusal = CaptureStorage.refusal(
            isLive: session.isLive, includeValues: options.includeValues, storing: false, signedOut: nil)
        {
            throw ProbeError.usage(refusal)
        }
        if let depth = arguments.int("--max-depth") { options.maxDepth = max(1, min(depth, 200)) }
        if let nodes = arguments.int("--max-nodes") { options.maxNodes = max(1, min(nodes, 50_000)) }
        let scope = arguments.string("--scope") ?? "webarea"
        let wholeWindow = scope == "window"
        // The application's own menus: structure and key equivalents. Used
        // to audit the development shell, which is not page content.
        if scope == "menubar" {
            guard let menuBar = AXBridge.menuBar(of: session.app) else {
                throw ProbeError.target("the application exposes no menu bar")
            }
            let (menus, menuStats) = AXBridge.capture(menuBar, options: options)
            var result: [String: Any] = ["pin": session.pinJSON, "nodes": menuStats.nodes, "scope": "menubar"]
            if let out = arguments.string("--out") {
                let url = URL(fileURLWithPath: out)
                try? FileManager.default.createDirectory(
                    at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
                let treeObject = try JSONSerialization.jsonObject(with: try JSONEncoder().encode(menus))
                let data = try JSONSerialization.data(
                    withJSONObject: ["scope": "menubar", "tree": treeObject], options: [.sortedKeys])
                try data.write(to: url, options: .atomic)
                result["out"] = url.path
            }
            return result
        }

        let (captured, stats) = AXBridge.capture(wholeWindow ? session.window : session.webArea, options: options)
        let tree = options.includeValues ? captured : captured.redactedForStorage()
        let webAreaTree = wholeWindow ? (captured.first { $0.role == "AXWebArea" }?.node ?? captured) : captured
        let origin = Origin.of(session.webAreaURL) ?? ""
        let subject = subjectLookup(origin: origin, isLive: session.isLive, arguments)
        let reading = PageReading.read(webAreaTree, isLive: session.isLive, subject: subject.policy)
        let condition = reading.condition
        let signedOut = session.isLive ? reading.signedOut : SignedOutEvaluator.evaluate(webAreaTree, subject: nil)
        // Signed-in pages of a live subject are out of scope: nothing about
        // one is stored or printed. Only a page verified signed out is stored.
        if CaptureStorage.refusal(
            isLive: session.isLive, includeValues: false, storing: arguments.string("--out") != nil,
            signedOut: signedOut) != nil
        {
            throw ProbeError.refused(.notSignedOut)
        }
        let interactive = webAreaTree.all { $0.isInteractive && $0.role != "AXStaticText" }
        let unnamed = interactive.filter { $0.node.name.isEmpty }.count

        var result: [String: Any] = [
            "pin": session.pinJSON,
            "origin": Origin.of(session.webAreaURL) ?? "",
            "path": session.pathname,
            "live": session.isLive,
            "nodes": stats.nodes,
            "truncated": stats.truncated,
            "seconds": (stats.seconds * 1000).rounded() / 1000,
            "condition": condition.report,
            "signedOut": signedOut.rawValue,
            "projectionVersion": SemanticProjection.version,
            "interactive": interactive.count,
            "interactiveUnnamed": unnamed,
        ]
        if let request = session.accessibilityRequest { result["accessibilityRequest"] = request }
        if let hash = subject.sha256 { result["subjectPolicySHA256"] = hash }
        // A local fixture's query string is the runner's own trial marker, so
        // a runner can tell a fresh load from the page it replaced. A live
        // subject's query string is page data and is never reported.
        if !session.isLive {
            result["query"] = URLComponents(string: session.webAreaURL)?.query ?? ""
        }

        if let out = arguments.string("--out") {
            let url = URL(fileURLWithPath: out)
            try? FileManager.default.createDirectory(
                at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
            let treeObject = try JSONSerialization.jsonObject(with: try encoder.encode(tree))
            var document = result
            document["capturedAt"] = ISO8601DateFormatter().string(from: Date())
            document["scope"] = wholeWindow ? "window" : "webarea"
            document["environment"] = environment(session)
            document["tree"] = treeObject
            let data = try JSONSerialization.data(withJSONObject: document, options: [.sortedKeys])
            try data.write(to: url, options: .atomic)
            result["out"] = url.path
        }
        return result
    }

    static func locate(_ arguments: Arguments) throws -> [String: Any] {
        let session = try ProbeSession.open(arguments)
        let located = try find(session, try NodeSelector(arguments))
        var element = summary(located.node)
        // Read-only: the element's own text, bounded. On a live subject this
        // is page text and belongs only in ignored evidence files.
        element["text"] = String(located.node.policyText(limit: 400).content.prefix(400))
        return ["pin": session.pinJSON, "element": element, "treePath": located.path]
    }

    static func focused(_ arguments: Arguments) throws -> [String: Any] {
        let session = try ProbeSession.open(arguments)
        guard let element = AXBridge.focusedElement(app: session.app) else {
            return ["pin": session.pinJSON, "focused": NSNull()]
        }
        return ["pin": session.pinJSON, "focused": summary(AXBridge.snapshot(element))]
    }

    // MARK: Output

    static func summary(_ node: AXNode) -> [String: Any] {
        var result: [String: Any] = ["role": node.role, "name": node.name, "actions": node.actions]
        if let value = node.subrole { result["subrole"] = value }
        if let value = node.domIdentifier { result["domID"] = value }
        if let value = node.help { result["help"] = value }
        if let value = node.enabled { result["enabled"] = value }
        if let value = node.focused { result["focused"] = value }
        if let value = node.selected { result["selected"] = value }
        if let value = node.expanded { result["expanded"] = value }
        if let value = node.required { result["required"] = value }
        if let value = node.invalid { result["invalid"] = value }
        if let value = node.checked { result["checked"] = value }
        if let value = node.live { result["live"] = value }
        if let frame = node.frame {
            result["frame"] = ["x": frame.x, "y": frame.y, "width": frame.width, "height": frame.height]
        }
        return result
    }

    /// The facts every artifact records so it can be reproduced.
    static func environment(_ session: ProbeSession) -> [String: Any] {
        var result: [String: Any] = [
            "locale": Locale.current.identifier,
            "reducedMotion": NSWorkspace.shared.accessibilityDisplayShouldReduceMotion,
            "macOS": ProcessInfo.processInfo.operatingSystemVersionString,
        ]
        if let scale = NSScreen.main?.backingScaleFactor { result["displayScale"] = Double(scale) }
        if let process = NSRunningApplication(processIdentifier: session.pin.pid),
           let url = process.bundleURL,
           let info = NSDictionary(contentsOf: url.appendingPathComponent("Contents/Info.plist"))
        {
            result["browser"] = [
                "bundleID": session.pin.bundleID,
                "version": info["CFBundleShortVersionString"] as? String ?? "",
                "build": info["CFBundleVersion"] as? String ?? "",
            ]
        }
        let viewport = AXBridge.snapshot(session.webArea).frame
        if let viewport {
            result["viewport"] = ["width": viewport.width, "height": viewport.height]
        }
        // Page zoom is not exposed through the accessibility API.
        result["zoom"] = "not-exposed"
        return result
    }
}
