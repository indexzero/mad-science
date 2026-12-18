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

// MARK: Probe state across invocations

/// Each probe invocation is one process, so the action budget and pace are
/// kept in a small state file. `arm` resets it.
struct ProbeState: Codable {
    var actionsTaken = 0
    var lastActionAt: Double?
    /// The application that was in front before `arm`, so `disarm` can give
    /// focus back to it.
    var previousFrontmostPID: Int32?
    /// Set when an action left the page somewhere unexpected. While it is
    /// set no further action is authorized. `arm` clears it.
    var abortedReason: String?

    static func directory(_ arguments: Arguments) -> URL {
        if let path = arguments.string("--state-dir") { return URL(fileURLWithPath: path, isDirectory: true) }
        if let path = ProcessInfo.processInfo.environment["A11Y_PROBE_STATE"], !path.isEmpty {
            return URL(fileURLWithPath: path, isDirectory: true)
        }
        return URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
            .appendingPathComponent("var/probe-state", isDirectory: true)
    }

    static func file(_ directory: URL, pid: Int32) -> URL {
        directory.appendingPathComponent("session-\(pid).json")
    }

    static func load(_ directory: URL, pid: Int32) -> ProbeState {
        guard let data = try? Data(contentsOf: file(directory, pid: pid)),
              let state = try? JSONDecoder().decode(ProbeState.self, from: data)
        else { return ProbeState() }
        return state
    }

    func save(_ directory: URL, pid: Int32) {
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        if let data = try? JSONEncoder().encode(self) {
            try? data.write(to: Self.file(directory, pid: pid), options: .atomic)
        }
    }

    var secondsSinceLastAction: Double? {
        lastActionAt.map { Date().timeIntervalSince1970 - $0 }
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
    var isLive: Bool {
        guard let origin = Origin.of(webAreaURL) else { return true }
        return !(origin.hasPrefix("http://127.0.0.1:") || origin.hasPrefix("http://localhost:"))
    }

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
        return ProbeSession(
            pin: TargetPin(bundleID: bundleID, pid: pid, windowID: windowID, allowedOrigins: origins),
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
            case .stopped, .condition: code = 2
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
    /// The capture is judged as a live page would be: the subject policy for
    /// its origin, a ready session, and fixture parity taken as passed, so
    /// that what is counted is the policy's own reading of each control.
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
        let isLive = !(origin.hasPrefix("http://127.0.0.1:") || origin.hasPrefix("http://localhost:"))
        let subject = isLive ? subjectPolicy(arguments, origin: origin) : nil

        let classifier = PageClassifier.standard
        let condition = classifier.classify(webArea)
        let signedOut = isLive ? SignedOutEvaluator.evaluate(webArea, subject: subject) : .signedOut
        let session = LiveSession(
            signedOut: signedOut, fixtureParityPassed: true, targetValid: true,
            actionsTaken: 0, secondsSinceLastAction: nil)
        let policy = LiveActionPolicy.standard

        // Every pressable or editable node, under every class.
        let controls = webArea.all { $0.isInteractive || $0.isTextEntry }
        var byClass: [String: Any] = [:]
        for actionClass in LiveActionClass.allCases {
            var counts: [String: Int] = [:]
            var allowedClasses: [String: Int] = [:]
            for control in controls {
                let context = ActionContext(
                    control: control.node, path: control.path, condition: condition,
                    isLive: isLive, subject: subject)
                switch policy.decide(actionClass: actionClass, context: context, session: session) {
                case .allow:
                    counts["allow", default: 0] += 1
                    let key = (control.node.domClasses ?? []).first { name in
                        subject?.classes[actionClass.rawValue]?.contains(name) == true
                    } ?? "(not declared)"
                    allowedClasses[key, default: 0] += 1
                case .refuse(let reason):
                    counts[reason.rawValue, default: 0] += 1
                }
            }
            byClass[actionClass.rawValue] = ["decisions": counts, "allowedByDeclaredClass": allowedClasses]
        }

        return [
            "capture": path,
            "origin": origin,
            "live": isLive,
            "subjectPolicy": subject != nil,
            "nodes": webArea.nodeCount,
            "truncated": webArea.subtreeTruncated,
            "condition": describe(condition),
            "signedOut": signedOut.rawValue,
            "controls": controls.count,
            "classes": byClass,
        ]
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
        let condition = PageClassifier.standard.classify(webAreaTree)
        let origin = Origin.of(session.webAreaURL) ?? ""
        let signedOut = SignedOutEvaluator.evaluate(
            webAreaTree, subject: session.isLive ? subjectPolicy(arguments, origin: origin) : nil)
        // Signed-in pages of a live subject are out of scope. Nothing about
        // one is stored or printed.
        if session.isLive, signedOut == .signedIn {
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
            "condition": describe(condition),
            "signedOut": signedOut.rawValue,
            "projectionVersion": SemanticProjection.version,
            "interactive": interactive.count,
            "interactiveUnnamed": unnamed,
        ]
        if let request = session.accessibilityRequest { result["accessibilityRequest"] = request }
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

    // MARK: Arming

    /// The one deliberate step that changes focus. It says what it is about
    /// to do, waits so a person can stop it, then brings the pinned window
    /// forward and resets the action budget.
    static func arm(_ arguments: Arguments) throws -> [String: Any] {
        try SafeInput.requirePostEventAccess()
        let session = try ProbeSession.open(arguments)
        let directory = ProbeState.directory(arguments)
        let notice = "ARMING: input will go to \(session.pin.bundleID) pid \(session.pin.pid) "
            + "window \(session.pin.windowID). Hold Control+Option+Command, or create "
            + "\(directory.appendingPathComponent("STOP").path), to stop.\n"
        FileHandle.standardError.write(Data(notice.utf8))
        if !arguments.has("--no-wait") { Thread.sleep(forTimeInterval: 3) }
        if let reason = SafeInput.emergencyStop(stateDirectory: directory) {
            throw ProbeError.stopped(reason)
        }
        var state = ProbeState()
        let previous = AXBridge.frontmostPID()
        if previous != session.pin.pid { state.previousFrontmostPID = previous }
        guard AXBridge.bringForward(app: session.app, window: session.window, pid: session.pin.pid) else {
            throw ProbeError.pin(.notFrontmost)
        }
        if let failure = TargetGuard.check(pin: session.pin, observation: session.observation(), forInput: true) {
            throw ProbeError.pin(failure)
        }
        state.save(directory, pid: session.pin.pid)
        return ["pin": session.pinJSON, "armed": true]
    }

    /// Ends an armed run and gives focus back to whatever was in front
    /// before it. Sends no input.
    static func disarm(_ arguments: Arguments) throws -> [String: Any] {
        let bundleID = try arguments.require("--bundle")
        let directory = ProbeState.directory(arguments)
        var restored = false
        var hidden = false
        var actions = 0
        for process in NSRunningApplication.runningApplications(withBundleIdentifier: bundleID) {
            if let wanted = arguments.int("--pid"), Int(process.processIdentifier) != wanted { continue }
            var state = ProbeState.load(directory, pid: process.processIdentifier)
            actions += state.actionsTaken
            if let previous = state.previousFrontmostPID,
               let app = NSRunningApplication(processIdentifier: previous), !app.isTerminated
            {
                let element = AXUIElementCreateApplication(previous)
                AXUIElementSetAttributeValue(element, "AXFrontmost" as CFString, kCFBooleanTrue)
                restored = true
            }
            state.previousFrontmostPID = nil
            state.save(directory, pid: process.processIdentifier)
            if !restored, arguments.int("--pid") != nil, AXBridge.frontmostPID() == process.processIdentifier {
                // Nothing recorded to return to: step out of the way so the
                // system gives focus to whatever was underneath.
                AXBridge.hide(app: AXUIElementCreateApplication(process.processIdentifier))
                hidden = true
            }
        }
        if hidden { return ["disarmed": true, "focusRestored": false, "hidden": true, "actionsTaken": actions] }
        return ["disarmed": true, "focusRestored": restored, "actionsTaken": actions]
    }

    // MARK: Action commands

    static func press(_ arguments: Arguments) throws -> [String: Any] {
        let session = try ProbeSession.open(arguments)
        let located = try find(session, try NodeSelector(arguments))
        let actionClass = try self.actionClass(arguments)
        // AXPress does not go through the keyboard or pointer, so it does not
        // need the window in front and takes no focus from the person.
        try authorize(session, located, actionClass, arguments, forInput: false)
        guard located.node.actions.contains("AXPress") else {
            // A disclosure with no press action is operated through its
            // expanded state, and only under the toggle-section class.
            if actionClass == .toggleSection, located.node.role == "AXDisclosureTriangle",
               let error = AXBridge.toggleExpanded(located.element)
            {
                record(session, arguments)
                return [
                    "pin": session.pinJSON, "performed": true, "channel": "ax-set-expanded",
                    "axError": Int(error.rawValue), "element": summary(located.node),
                ]
            }
            return [
                "pin": session.pinJSON, "performed": false, "channel": "ax-press",
                "reason": "no-ax-press-action", "element": summary(located.node),
                "expandedSettable": AXBridge.isSettable(located.element, "AXExpanded"),
            ]
        }
        let error = AXBridge.press(located.element)
        record(session, arguments)
        // The platform can report cannotComplete after the press was
        // delivered, so the outcome is judged by its effect, not this code.
        var result: [String: Any] = [
            "pin": session.pinJSON, "performed": true, "channel": "ax-press",
            "axError": Int(error.rawValue), "element": summary(located.node),
        ]
        if actionClass == .dismissOverlay, session.isLive {
            result["overlayGone"] = verifyDismissed(session, arguments, before: located)
        }
        return result
    }

    static func click(_ arguments: Arguments) throws -> [String: Any] {
        try SafeInput.requirePostEventAccess()
        let session = try ProbeSession.open(arguments)
        var located = try find(session, try NodeSelector(arguments))
        let actionClass = try self.actionClass(arguments)
        try authorize(session, located, actionClass, arguments, forInput: true)

        if located.node.actions.contains("AXScrollToVisible") {
            AXUIElementPerformAction(located.element, "AXScrollToVisible" as CFString)
            Thread.sleep(forTimeInterval: 0.3)
            located = try find(session, try NodeSelector(arguments))
        }
        guard let frame = located.node.frame, !frame.isEmpty else {
            throw ProbeError.target("the element has no on-screen frame")
        }
        // Re-check at the last moment: focus can move between the policy
        // decision and the event.
        try lastMomentGuard(session, arguments)
        try SafeInput.click(at: frame.center, pinnedPID: session.pin.pid)
        record(session, arguments)
        var result: [String: Any] = [
            "pin": session.pinJSON, "performed": true, "channel": "pointer",
            "element": summary(located.node),
        ]
        if actionClass == .dismissOverlay, session.isLive {
            result["overlayGone"] = verifyDismissed(session, arguments, before: located)
        }
        return result
    }

    /// Moves keyboard focus with Tab until it lands on the selected element.
    /// Tab only navigates, so no action class is needed, but the target must
    /// be armed. Not reaching the element is a result, not an error: it is
    /// the evidence that the control has no keyboard path.
    static func tabTo(_ arguments: Arguments) throws -> [String: Any] {
        try SafeInput.requirePostEventAccess()
        let session = try ProbeSession.open(arguments)
        let selector = try NodeSelector(arguments)
        let limit = max(1, min(arguments.int("--max") ?? 40, 200))
        let modifiers: CGEventFlags = arguments.has("--option-tab") ? [.maskAlternate] : []

        if session.isLive {
            let origin = Origin.of(session.webAreaURL) ?? ""
            guard let expected = arguments.string("--expect-path"),
                  subjectPolicy(arguments, origin: origin)?.paths.contains(expected) == true
            else { throw ProbeError.pin(.offPath) }
            let (tree, _) = AXBridge.capture(session.webArea, options: CaptureOptions())
            switch PageClassifier.standard.classify(tree) {
            case .challenge(let kind): throw ProbeError.condition("challenge:\(kind.rawValue)")
            case .gate(let kind): throw ProbeError.condition("gate:\(kind.rawValue)")
            case .unreadable: throw ProbeError.condition("unreadable")
            case .overlay, .clear: break
            }
            guard SignedOutEvaluator.evaluate(tree, subject: subjectPolicy(arguments, origin: origin)) == .signedOut,
                  parityEvidence(arguments, bundleID: session.pin.bundleID)
            else { throw ProbeError.refused(.notSignedOut) }
        }
        try lastMomentGuard(session, arguments)
        // A control that already holds focus needs no Tab at all. A modal
        // dialog that moves focus to its close button is the usual case.
        if let element = AXBridge.focusedElement(app: session.app),
           AXBridge.isInside(element, webArea: session.webArea),
           selector.matches(AXBridge.snapshot(element))
        {
            return [
                "pin": session.pinJSON, "reached": true, "tabs": 0, "stops": [],
                "alreadyFocused": true, "leftDocument": false,
                "optionTab": arguments.has("--option-tab"),
            ]
        }
        // Otherwise start from the document, not from browser chrome.
        AXUIElementSetAttributeValue(session.webArea, "AXFocused" as CFString, kCFBooleanTrue)
        Thread.sleep(forTimeInterval: 0.15)

        var stops: [[String: Any]] = []
        var reached = false
        var leftDocument = false
        for _ in 0..<limit {
            try lastMomentGuard(session, arguments)
            try SafeInput.key(.tab, modifiers: modifiers)
            Thread.sleep(forTimeInterval: 0.15)
            guard let element = AXBridge.focusedElement(app: session.app) else { continue }
            // Focus that has moved into browser chrome has left the page.
            // Stop there: the element is not reachable from the document.
            guard AXBridge.isInside(element, webArea: session.webArea) else {
                leftDocument = true
                break
            }
            let node = AXBridge.snapshot(element)
            var stop: [String: Any] = ["role": node.role]
            if let id = node.domIdentifier { stop["domID"] = id }
            stops.append(stop)
            // With a position, "reached" means focus is on that exact element.
            if selector.index != nil {
                if let wanted = try? find(session, selector), CFEqual(wanted.element, element) {
                    reached = true
                    break
                }
            } else if selector.matches(node) {
                reached = true
                break
            }
        }
        return [
            "pin": session.pinJSON, "reached": reached, "tabs": stops.count,
            "stops": stops, "leftDocument": leftDocument,
            "optionTab": arguments.has("--option-tab"),
        ]
    }

    /// Sends Return or Space to the selected element, which must hold
    /// keyboard focus already.
    static func key(_ arguments: Arguments) throws -> [String: Any] {
        try SafeInput.requirePostEventAccess()
        let session = try ProbeSession.open(arguments)
        let located = try find(session, try NodeSelector(arguments))
        let actionClass = try self.actionClass(arguments)
        let keyName = try arguments.require("--key")
        let specialKey: SpecialKey
        switch keyName {
        case "return": specialKey = .return
        case "space": specialKey = .space
        default: throw ProbeError.usage("--key must be return or space")
        }
        try authorize(session, located, actionClass, arguments, forInput: true)
        try requireFocus(session, on: located)
        try lastMomentGuard(session, arguments)
        try SafeInput.key(specialKey)
        record(session, arguments)
        return [
            "pin": session.pinJSON, "performed": true, "channel": "keyboard",
            "key": keyName, "element": summary(located.node),
        ]
    }

    /// Types a stake amount into the selected field, which must hold
    /// keyboard focus. On a live subject the amount is the policy's fixed
    /// small amount. Nothing is ever submitted.
    static func type(_ arguments: Arguments) throws -> [String: Any] {
        try SafeInput.requirePostEventAccess()
        let session = try ProbeSession.open(arguments)
        let located = try find(session, try NodeSelector(arguments))
        try authorize(session, located, .enterStake, arguments, forInput: true)
        try requireFocus(session, on: located)

        var text = LiveActionPolicy.standard.stakeAmount
        if !session.isLive, let requested = arguments.string("--text") {
            guard !requested.isEmpty, requested.count <= 4, requested.allSatisfy(\.isNumber) else {
                throw ProbeError.usage("--text must be one to four digits")
            }
            text = requested
        }
        try lastMomentGuard(session, arguments)
        try SafeInput.type(text)
        record(session, arguments)
        return [
            "pin": session.pinJSON, "performed": true, "channel": "keyboard",
            "typedDigits": text.count, "element": summary(located.node),
        ]
    }

    // MARK: Shared steps

    static func actionClass(_ arguments: Arguments) throws -> LiveActionClass? {
        guard let text = arguments.string("--action-class") else { return nil }
        guard let value = LiveActionClass(rawValue: text) else {
            throw ProbeError.usage(
                "--action-class must be one of " + LiveActionClass.allCases.map(\.rawValue).joined(separator: ", "))
        }
        return value
    }

    /// The reviewed policy for a live origin: `rules/subjects/<host>.policy.json`
    /// under the working directory, or the file named by `--subject-policy`.
    /// A policy written for another origin is not this origin's policy.
    static func subjectPolicy(_ arguments: Arguments, origin: String) -> SubjectPolicy? {
        let url: URL
        if let path = arguments.string("--subject-policy") {
            url = URL(fileURLWithPath: path)
        } else {
            guard let host = URLComponents(string: origin)?.host else { return nil }
            url = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
                .appendingPathComponent("rules/subjects/\(host).policy.json")
        }
        guard let data = try? Data(contentsOf: url),
              let policy = try? JSONDecoder().decode(SubjectPolicy.self, from: data),
              policy.origin == origin
        else { return nil }
        return policy
    }

    /// Exactly one element may match, and it must still be the same element
    /// when it is read again.
    static func find(_ session: ProbeSession, _ selector: NodeSelector) throws -> Located {
        // The policy reads control values too: a name can be held there.
        // This tree stays in memory and is never written anywhere.
        var options = CaptureOptions()
        options.includeValues = true
        let (tree, _) = AXBridge.capture(session.webArea, options: options)
        let matches = tree.all { selector.matches($0) }
        guard let match = selector.pick(matches) else {
            throw ProbeError.target(
                matches.isEmpty
                    ? "no element matches"
                    : selector.index != nil
                        ? "only \(matches.count) elements match; there is no element at that index"
                        : "\(matches.count) elements match; refusing to guess")
        }
        guard let element = AXBridge.resolve(root: session.webArea, path: match.path) else {
            throw ProbeError.target("the element moved during capture")
        }
        let fresh = AXBridge.snapshot(element)
        guard fresh.role == match.node.role, fresh.domIdentifier == match.node.domIdentifier,
              fresh.domClasses == match.node.domClasses
        else {
            throw ProbeError.target("the element changed between capture and action")
        }
        var node = match.node
        node.enabled = fresh.enabled
        node.focused = fresh.focused
        node.actions = fresh.actions
        node.frame = fresh.frame
        return Located(node: node, path: match.path, element: element, tree: tree)
    }

    /// Everything that must hold before an action: no emergency stop, no
    /// earlier abort, a readable page with no challenge and no gate, no
    /// overlay over the control, a valid pinned target on the declared path,
    /// and a policy decision made from what the live control says about
    /// itself.
    static func authorize(
        _ session: ProbeSession,
        _ located: Located,
        _ actionClass: LiveActionClass?,
        _ arguments: Arguments,
        forInput: Bool
    ) throws {
        let directory = ProbeState.directory(arguments)
        if let reason = SafeInput.emergencyStop(stateDirectory: directory) {
            throw ProbeError.stopped(reason)
        }
        var state = ProbeState.load(directory, pid: session.pin.pid)
        if let aborted = state.abortedReason {
            // An earlier action left the page somewhere unexpected. Nothing
            // more happens until the target is armed again.
            throw ProbeError.stopped("an earlier action aborted this run: \(aborted)")
        }

        let condition = PageClassifier.standard.classify(located.tree)
        switch condition {
        case .challenge(let kind):
            // A real challenge ends the run in this browser. Nothing here
            // works around it.
            throw ProbeError.condition("challenge:\(kind.rawValue)")
        case .gate(let kind):
            // A dialog asking for a log-in, an age, a location, a payment, or
            // proof of being human is for a person. It is never closed here.
            throw ProbeError.condition("gate:\(kind.rawValue)")
        case .unreadable:
            throw ProbeError.condition("unreadable")
        case .overlay(let facts):
            // An overlay is page content. It may be closed through its own
            // close control; anything it covers waits until it is gone.
            let inside = located.path.starts(with: facts.containerPath)
            if !inside && facts.covers(located.node) {
                throw ProbeError.condition("overlay-present")
            }
        case .clear:
            break
        }

        let origin = Origin.of(session.webAreaURL) ?? ""
        let subject = session.isLive ? subjectPolicy(arguments, origin: origin) : nil
        var pin = session.pin
        pin.expectedPath = arguments.string("--expect-path")
        if session.isLive {
            // A live action is declared for one page. Without that, or on a
            // page the subject's policy does not list, there is no action.
            guard let expected = pin.expectedPath, subject?.paths.contains(expected) == true else {
                throw ProbeError.pin(.offPath)
            }
        }
        if let failure = TargetGuard.check(pin: pin, observation: session.observation(), forInput: forInput) {
            throw ProbeError.pin(failure)
        }

        var policy = LiveActionPolicy.standard
        let signedOut: SignedOutState
        let parity: Bool
        if session.isLive {
            signedOut = SignedOutEvaluator.evaluate(located.tree, subject: subject)
            parity = parityEvidence(arguments, bundleID: session.pin.bundleID)
        } else {
            // Local fixtures have no account and need no parity proof, and a
            // full fixture matrix is many more actions than a live run.
            signedOut = .signedOut
            parity = true
            policy.actionBudget = 2000
            policy.minimumSecondsBetweenActions = 0.25
        }

        // Keep an ordinary pace by waiting, rather than failing, when the
        // previous action was very recent.
        if let gap = state.secondsSinceLastAction, gap < policy.minimumSecondsBetweenActions {
            Thread.sleep(forTimeInterval: policy.minimumSecondsBetweenActions - gap)
            state = ProbeState.load(directory, pid: session.pin.pid)
        }

        let live = LiveSession(
            signedOut: signedOut, fixtureParityPassed: parity, targetValid: true,
            actionsTaken: state.actionsTaken, secondsSinceLastAction: state.secondsSinceLastAction)
        let context = ActionContext(
            control: located.node, path: located.path, condition: condition,
            isLive: session.isLive, subject: subject)
        if case .refuse(let refusal) = policy.decide(actionClass: actionClass, context: context, session: live) {
            throw ProbeError.refused(refusal)
        }
    }

    /// After an overlay's close control is pressed, the overlay must be gone
    /// and the page must be the same page. If either is not so, the run is
    /// marked aborted and nothing further is allowed until it is armed again.
    static func verifyDismissed(_ session: ProbeSession, _ arguments: Arguments, before: Located) -> Bool {
        Thread.sleep(forTimeInterval: 0.5)
        let directory = ProbeState.directory(arguments)
        var problem: String?
        let nowURL = AXBridge.urlString(AXBridge.copy(session.webArea, "AXURL")) ?? ""
        let was = URLComponents(string: session.webAreaURL)
        let now = URLComponents(string: nowURL)
        if Origin.of(nowURL) != Origin.of(session.webAreaURL) || now?.path != was?.path {
            problem = "the page changed after the close control was pressed"
        } else {
            let (tree, _) = AXBridge.capture(session.webArea, options: CaptureOptions())
            if case .overlay(let facts) = PageClassifier.standard.classify(tree),
               case .overlay(let earlier) = PageClassifier.standard.classify(before.tree),
               facts.containerPath == earlier.containerPath
            {
                problem = "the overlay is still there after its close control was pressed"
            }
        }
        if let problem {
            var state = ProbeState.load(directory, pid: session.pin.pid)
            state.abortedReason = problem
            state.save(directory, pid: session.pin.pid)
            return false
        }
        return true
    }

    static func lastMomentGuard(_ session: ProbeSession, _ arguments: Arguments) throws {
        if let reason = SafeInput.emergencyStop(stateDirectory: ProbeState.directory(arguments)) {
            throw ProbeError.stopped(reason)
        }
        var pin = session.pin
        pin.expectedPath = arguments.string("--expect-path")
        if let failure = TargetGuard.check(pin: pin, observation: session.observation(), forInput: true) {
            throw ProbeError.pin(failure)
        }
    }

    static func requireFocus(_ session: ProbeSession, on located: Located) throws {
        guard let focused = AXBridge.focusedElement(app: session.app),
              CFEqual(focused, located.element)
        else {
            throw ProbeError.target("the selected element does not hold keyboard focus")
        }
    }

    static func record(_ session: ProbeSession, _ arguments: Arguments) {
        let directory = ProbeState.directory(arguments)
        var state = ProbeState.load(directory, pid: session.pin.pid)
        state.actionsTaken += 1
        state.lastActionAt = Date().timeIntervalSince1970
        state.save(directory, pid: session.pin.pid)
        Thread.sleep(forTimeInterval: 0.35)
    }

    /// On a live subject, input is allowed only after the fixture parity
    /// matrix has passed in this same browser. The runner writes that file.
    static func parityEvidence(_ arguments: Arguments, bundleID: String) -> Bool {
        guard let path = arguments.string("--parity"),
              let data = try? Data(contentsOf: URL(fileURLWithPath: path)),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              object["bundleID"] as? String == bundleID,
              object["passed"] as? Bool == true,
              let stamp = object["completedAt"] as? String,
              let date = ISO8601DateFormatter().date(from: stamp)
        else { return false }
        return Date().timeIntervalSince(date) < 24 * 60 * 60
    }

    // MARK: Output

    static func describe(_ condition: PageCondition) -> [String: Any] {
        switch condition {
        case .clear:
            return ["kind": "clear"]
        case .unreadable:
            return ["kind": "unreadable"]
        case .gate(let kind):
            return ["kind": "gate", "gate": kind.rawValue]
        case .challenge(let kind):
            return ["kind": "challenge", "challenge": kind.rawValue]
        case .overlay(let facts):
            var result: [String: Any] = [
                "kind": "overlay", "containerPath": facts.containerPath,
                "hasAcceptControl": facts.hasAcceptControl,
            ]
            if let frame = facts.frame {
                result["frame"] = ["x": frame.x, "y": frame.y, "width": frame.width, "height": frame.height]
            }
            if let path = facts.closeControlPath { result["closeControlPath"] = path }
            return result
        }
    }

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
