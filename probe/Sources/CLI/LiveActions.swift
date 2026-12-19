import A11yProbeKit
import AppKit
import ApplicationServices
import AXorcist
import Foundation

// MARK: Run state on disk

/// Where one session's run state lives. A live origin's is at one fixed
/// place under the repository root, keyed by origin; a fixture's follows
/// `--state-dir` and is keyed by process, as the fixture matrix expects.
@MainActor
struct StateStore {
    let file: URL
    let isLive: Bool

    static func fixtureDirectory(_ arguments: Arguments) -> URL {
        if let path = arguments.string("--state-dir") { return URL(fileURLWithPath: path, isDirectory: true) }
        if let path = ProcessInfo.processInfo.environment["A11Y_PROBE_STATE"], !path.isEmpty {
            return URL(fileURLWithPath: path, isDirectory: true)
        }
        return URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
            .appendingPathComponent("var/probe-state", isDirectory: true)
    }

    static func live(origin: String) throws -> StateStore {
        guard let locations = ProbeCLI.locations() else {
            throw ProbeError.state("the repository root cannot be found from the probe executable")
        }
        return StateStore(file: locations.liveState(origin: origin), isLive: true)
    }

    static func fixture(_ arguments: Arguments, pid: Int32) -> StateStore {
        StateStore(file: fixtureDirectory(arguments).appendingPathComponent("session-\(pid).json"), isLive: false)
    }

    static func forSession(_ session: ProbeSession, _ arguments: Arguments) throws -> StateStore {
        session.isLive
            ? try live(origin: Origin.of(session.webAreaURL) ?? "")
            : fixture(arguments, pid: session.pin.pid)
    }

    func load() -> RunStateLoad {
        guard FileManager.default.fileExists(atPath: file.path) else { return .missing }
        guard let data = try? Data(contentsOf: file) else { return .unreadable("the run state cannot be read") }
        return RunState.load(data)
    }

    /// Throws when the state cannot be written. A live action is never sent
    /// without its record.
    func save(_ state: RunState) throws {
        do {
            try FileManager.default.createDirectory(
                at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try state.encoded().write(to: file, options: .atomic)
        } catch {
            throw ProbeError.state("the run state cannot be written")
        }
    }

    /// A fixture's state that cannot be read starts fresh, as before.
    func loadOrFresh() -> RunState {
        if case .loaded(let state) = load() { return state }
        return RunState()
    }
}

// MARK: Arming and the input commands

@MainActor
extension ProbeCLI {
    /// The repository root, found by walking up from the probe executable.
    static func locations() -> ProbeLocations? {
        let start = (Bundle.main.executableURL ?? URL(fileURLWithPath: CommandLine.arguments[0]))
            .resolvingSymlinksInPath().deletingLastPathComponent()
        return ProbeLocations.findRoot(from: start, fileExists: FileManager.default.fileExists(atPath:))
            .map(ProbeLocations.init(root:))
    }

    /// The emergency stop: the keys, the STOP file at its fixed place, and,
    /// for a fixture, a STOP file in its state directory too.
    static func stopReason(_ arguments: Arguments, isLive: Bool) -> String? {
        var directories: [URL] = []
        if let locations = locations() { directories.append(locations.stateDirectory) }
        if !isLive { directories.append(StateStore.fixtureDirectory(arguments)) }
        return SafeInput.emergencyStop(stateDirectories: directories)
    }

    /// On a live origin: `rules/subjects/<host>.policy.json` under the
    /// repository root, for an origin on `rules/allowlist.json`. Neither the
    /// working directory nor `--subject-policy` is read. On a loopback
    /// fixture `--subject-policy` may name one, for tests.
    static func subjectLookup(origin: String, isLive: Bool, _ arguments: Arguments) -> SubjectLookup {
        if !isLive {
            guard let path = arguments.string("--subject-policy"),
                  let data = try? Data(contentsOf: URL(fileURLWithPath: path)),
                  let policy = try? JSONDecoder().decode(SubjectPolicy.self, from: data)
            else { return .unavailable("no subject policy for a fixture") }
            return .loaded(policy, sha256: SubjectPolicyStore.sha256(data))
        }
        guard let locations = locations() else { return .unavailable("the repository root cannot be found") }
        guard let host = URLComponents(string: origin)?.host else { return .unavailable("no host") }
        return SubjectPolicyStore.lookup(
            origin: origin,
            allowlist: try? Data(contentsOf: locations.allowlist),
            policyFile: try? Data(contentsOf: locations.subjectPolicy(host: host)))
    }

    /// The fixture parity evidence for this browser, from its fixed place.
    static func parityFailure(bundleID: String) -> ParityFailure? {
        guard let locations = locations() else { return .missing }
        guard let browser = ParityCheck.browserKey(bundleID: bundleID) else { return .unsupportedBrowser }
        return ParityCheck.evaluate(
            parity: try? Data(contentsOf: locations.parity(browser: browser)),
            bundleID: bundleID, now: Date(),
            read: { relative in locations.file(relative).flatMap { try? Data(contentsOf: $0) } },
            fileExists: { relative in
                locations.file(relative).map { FileManager.default.fileExists(atPath: $0.path) } ?? false
            })
    }

    static func map(_ failure: AuthorizationFailure) -> ProbeError {
        switch failure {
        case .stopped(let text): return .stopped(text)
        case .target(let text): return .target(text)
        case .pin(let pin): return .pin(pin)
        case .condition(let text): return .condition(text)
        case .refused(let refusal): return .refused(refusal)
        case .state(let text): return .state(text)
        }
    }

    /// Gathers the facts and asks the Kit. Throws the refusal; on a stop,
    /// records it first.
    static func authorize(
        _ session: ProbeSession, _ located: Located, _ command: ProbeCommand,
        _ actionClass: LiveActionClass?, _ arguments: Arguments, store: StateStore
    ) throws -> Authorization {
        let origin = Origin.of(session.webAreaURL) ?? ""
        let subject = subjectLookup(origin: origin, isLive: session.isLive, arguments)
        // Keep an ordinary pace by waiting, rather than failing, when the
        // previous action was very recent.
        if case .loaded(let state) = store.load(), let gap = state.secondsSinceLastAction(now: Date().timeIntervalSince1970) {
            let pace = ActionAuthorizer.policy(isLive: session.isLive).minimumSecondsBetweenActions
            if gap >= 0, gap < pace { Thread.sleep(forTimeInterval: pace - gap) }
        }
        let facts = ActionFacts(
            command: command, actionClass: actionClass, tree: located.tree, path: located.path,
            control: located.node, fresh: located.fresh, openedURL: session.webAreaURL,
            expectedPath: arguments.string("--expect-path"), subject: subject,
            parity: session.isLive ? parityFailure(bundleID: session.pin.bundleID) : nil,
            state: store.load(), observation: session.observation(), pin: session.pin,
            stopReason: stopReason(arguments, isLive: session.isLive), now: Date().timeIntervalSince1970)
        let authorization = ActionAuthorizer.authorize(facts)
        if let failure = authorization.failure {
            if let stopped = authorization.state { try? store.save(stopped) }
            throw map(failure)
        }
        return authorization
    }

    /// Writes the record of the action about to be sent. Nothing is sent if
    /// it cannot be written.
    static func commit(_ authorization: Authorization, store: StateStore) throws {
        guard let state = authorization.state else { throw ProbeError.state("nothing to record") }
        try store.save(state)
    }

    static func result(_ session: ProbeSession, _ authorization: Authorization, _ fields: [String: Any]) -> [String: Any] {
        var result = fields
        result["pin"] = session.pinJSON
        result["live"] = session.isLive
        if let hash = authorization.subjectSHA256 { result["subjectPolicySHA256"] = hash }
        if let reading = authorization.reading { result["condition"] = reading.condition.report }
        return result
    }

    /// The one deliberate step that changes focus. It says what it is about
    /// to do, waits so a person can stop it, then brings the pinned window
    /// forward and starts a fresh run. On a live origin the per-day count
    /// is kept, and a page that reads signed out is recorded as verified.
    static func arm(_ arguments: Arguments) throws -> [String: Any] {
        try SafeInput.requirePostEventAccess()
        let session = try ProbeSession.open(arguments)
        let store = try StateStore.forSession(session, arguments)
        let stopPath = locations()?.stopFile.path ?? StateStore.fixtureDirectory(arguments).appendingPathComponent("STOP").path
        let notice = "ARMING: input will go to \(session.pin.bundleID) pid \(session.pin.pid) "
            + "window \(session.pin.windowID). Hold Control+Option+Command, or create \(stopPath), to stop.\n"
        FileHandle.standardError.write(Data(notice.utf8))
        if !arguments.has("--no-wait") { Thread.sleep(forTimeInterval: 3) }
        if let reason = stopReason(arguments, isLive: session.isLive) { throw ProbeError.stopped(reason) }

        let now = Date().timeIntervalSince1970
        let previousState: RunState
        switch store.load() {
        case .loaded(let state): previousState = state
        case .missing: previousState = RunState()
        case .unreadable(let why):
            if session.isLive { throw ProbeError.state(why) }
            previousState = RunState()
        }
        let previous = AXBridge.frontmostPID()
        var state = previousState.rearmed(now: now, previousFrontmostPID: previous != session.pin.pid ? previous : nil)
        guard AXBridge.bringForward(app: session.app, window: session.window, pid: session.pin.pid) else {
            throw ProbeError.pin(.notFrontmost)
        }
        if let failure = TargetGuard.check(pin: session.pin, observation: session.observation(), forInput: true) {
            throw ProbeError.pin(failure)
        }
        var result: [String: Any] = ["pin": session.pinJSON, "armed": true, "live": session.isLive]
        if session.isLive {
            let origin = Origin.of(session.webAreaURL) ?? ""
            let subject = subjectLookup(origin: origin, isLive: true, arguments)
            let (tree, _) = AXBridge.capture(session.webArea, options: CaptureOptions())
            let reading = PageReading.read(tree, isLive: true, subject: subject.policy)
            if reading.signedOut == .signedOut {
                state.verification = SignedOutVerification(origin: origin, path: session.pathname, at: now)
            }
            result["signedOut"] = reading.signedOut.rawValue
            result["condition"] = reading.condition.report
            if let hash = subject.sha256 { result["subjectPolicySHA256"] = hash }
        }
        try store.save(state)
        return result
    }

    /// Ends an armed run and gives focus back to whatever was in front
    /// before it. Sends no input. `--origin` names a live run's state.
    static func disarm(_ arguments: Arguments) throws -> [String: Any] {
        let bundleID = try arguments.require("--bundle")
        var restored = false
        var hidden = false
        var actions = 0
        let liveOrigin = arguments.string("--origin").flatMap(Origin.of).flatMap { Origin.isLoopbackFixture($0) ? nil : $0 }
        for process in NSRunningApplication.runningApplications(withBundleIdentifier: bundleID) {
            if let wanted = arguments.int("--pid"), Int(process.processIdentifier) != wanted { continue }
            let store = try liveOrigin.map { try StateStore.live(origin: $0) }
                ?? StateStore.fixture(arguments, pid: process.processIdentifier)
            var state = store.loadOrFresh()
            actions += state.actionsTaken
            if let previous = state.previousFrontmostPID,
               let app = NSRunningApplication(processIdentifier: previous), !app.isTerminated
            {
                let element = AXUIElementCreateApplication(previous)
                AXUIElementSetAttributeValue(element, "AXFrontmost" as CFString, kCFBooleanTrue)
                restored = true
            }
            state.previousFrontmostPID = nil
            try? store.save(state)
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

    static func press(_ arguments: Arguments) throws -> [String: Any] {
        let session = try ProbeSession.open(arguments)
        let store = try StateStore.forSession(session, arguments)
        let located = try find(session, try NodeSelector(arguments))
        let actionClass = try self.actionClass(arguments)
        // On a fixture AXPress takes no focus from the person. On a live
        // subject the browser must be in front for it too.
        let authorization = try authorize(session, located, .press, actionClass, arguments, store: store)
        guard located.node.actions.contains("AXPress") else {
            // A disclosure with no press action is operated through its
            // expanded state, and only under the toggle-section class.
            if actionClass == .toggleSection, located.node.role == "AXDisclosureTriangle",
               AXBridge.isSettable(located.element, "AXExpanded")
            {
                try commit(authorization, store: store)
                let error = AXBridge.toggleExpanded(located.element)
                var fields: [String: Any] = [
                    "performed": true, "channel": "ax-set-expanded", "element": summary(located.node),
                ]
                if let error { fields["axError"] = Int(error.rawValue) }
                try checkEffect(session, located, .press, actionClass, authorization, arguments, store: store, typed: nil)
                return result(session, authorization, fields)
            }
            return result(session, authorization, [
                "performed": false, "channel": "ax-press", "reason": "no-ax-press-action",
                "element": summary(located.node), "expandedSettable": AXBridge.isSettable(located.element, "AXExpanded"),
            ])
        }
        try commit(authorization, store: store)
        let error = AXBridge.press(located.element)
        Thread.sleep(forTimeInterval: 0.35)
        // The platform can report cannotComplete after the press was
        // delivered, so the outcome is judged by its effect, not this code.
        try checkEffect(session, located, .press, actionClass, authorization, arguments, store: store, typed: nil)
        return result(session, authorization, [
            "performed": true, "channel": "ax-press", "axError": Int(error.rawValue), "element": summary(located.node),
        ])
    }

    static func click(_ arguments: Arguments) throws -> [String: Any] {
        try SafeInput.requirePostEventAccess()
        let session = try ProbeSession.open(arguments)
        let store = try StateStore.forSession(session, arguments)
        var located = try find(session, try NodeSelector(arguments))
        let actionClass = try self.actionClass(arguments)
        var authorization = try authorize(session, located, .click, actionClass, arguments, store: store)

        if located.node.actions.contains("AXScrollToVisible") {
            AXUIElementPerformAction(located.element, "AXScrollToVisible" as CFString)
            Thread.sleep(forTimeInterval: 0.3)
            // What is found after the scroll is judged again, in full.
            located = try find(session, try NodeSelector(arguments))
            authorization = try authorize(session, located, .click, actionClass, arguments, store: store)
        }
        guard let frame = located.node.frame, !frame.isEmpty else {
            throw ProbeError.target("the element has no on-screen frame")
        }
        // Re-check at the last moment: focus can move between the policy
        // decision and the event.
        try lastMomentGuard(session, arguments)
        // The point must be inside the pinned window, and what the pinned
        // application has at that point must be the element or inside it.
        let point = frame.center
        if let failure = PointerCheck.verdict(
            point: point, window: AXBridge.frame(of: session.window),
            hitChain: AXBridge.hitChain(app: session.app, x: point.x, y: point.y, target: located.element))
        {
            throw ProbeError.pin(failure)
        }
        try commit(authorization, store: store)
        try SafeInput.click(at: point, pinnedPID: session.pin.pid)
        Thread.sleep(forTimeInterval: 0.35)
        try checkEffect(session, located, .click, actionClass, authorization, arguments, store: store, typed: nil)
        return result(session, authorization, [
            "performed": true, "channel": "pointer", "element": summary(located.node),
        ])
    }

    /// Moves keyboard focus with Tab until it lands on the selected element.
    /// Tab only navigates, so no action class is needed, but the run's stop,
    /// abort, budget, and page checks apply, and its use is recorded. Not
    /// reaching the element is a result, not an error: it is the evidence
    /// that the control has no keyboard path.
    static func tabTo(_ arguments: Arguments) throws -> [String: Any] {
        try SafeInput.requirePostEventAccess()
        let session = try ProbeSession.open(arguments)
        let store = try StateStore.forSession(session, arguments)
        let selector = try NodeSelector(arguments)
        let limit = max(1, min(arguments.int("--max") ?? 40, 200))
        let modifiers: CGEventFlags = arguments.has("--option-tab") ? [.maskAlternate] : []
        let located = try find(session, selector)
        let authorization = try authorize(session, located, .tabTo, nil, arguments, store: store)
        try lastMomentGuard(session, arguments)
        try commit(authorization, store: store)
        // A control that already holds focus needs no Tab at all. A modal
        // dialog that moves focus to its close button is the usual case.
        if let element = AXBridge.focusedElement(app: session.app),
           AXBridge.isInside(element, webArea: session.webArea),
           selector.matches(AXBridge.snapshot(element))
        {
            return result(session, authorization, [
                "reached": true, "tabs": 0, "stops": [], "alreadyFocused": true, "leftDocument": false,
                "optionTab": arguments.has("--option-tab"),
            ])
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
        return result(session, authorization, [
            "reached": reached, "tabs": stops.count, "stops": stops, "leftDocument": leftDocument,
            "optionTab": arguments.has("--option-tab"),
        ])
    }

    /// Sends Return or Space to the selected element, which must hold
    /// keyboard focus already.
    static func key(_ arguments: Arguments) throws -> [String: Any] {
        try SafeInput.requirePostEventAccess()
        let session = try ProbeSession.open(arguments)
        let store = try StateStore.forSession(session, arguments)
        let located = try find(session, try NodeSelector(arguments))
        let actionClass = try self.actionClass(arguments)
        let keyName = try arguments.require("--key")
        let specialKey: SpecialKey
        switch keyName {
        case "return": specialKey = .return
        case "space": specialKey = .space
        default: throw ProbeError.usage("--key must be return or space")
        }
        let authorization = try authorize(session, located, .key, actionClass, arguments, store: store)
        try requireFocus(session, on: located)
        try lastMomentGuard(session, arguments)
        try commit(authorization, store: store)
        try SafeInput.key(specialKey)
        Thread.sleep(forTimeInterval: 0.35)
        try checkEffect(session, located, .key, actionClass, authorization, arguments, store: store, typed: nil)
        return result(session, authorization, [
            "performed": true, "channel": "keyboard", "key": keyName, "element": summary(located.node),
        ])
    }

    /// Types a stake amount into the selected field, which must hold
    /// keyboard focus and be empty. On a live subject the amount is the
    /// policy's fixed small amount. Nothing is ever submitted.
    static func type(_ arguments: Arguments) throws -> [String: Any] {
        try SafeInput.requirePostEventAccess()
        let session = try ProbeSession.open(arguments)
        let store = try StateStore.forSession(session, arguments)
        let located = try find(session, try NodeSelector(arguments))
        var text = LiveActionPolicy.standard.stakeAmount
        if !session.isLive, let requested = arguments.string("--text") {
            guard !requested.isEmpty, requested.count <= 4, requested.allSatisfy(\.isNumber) else {
                throw ProbeError.usage("--text must be one to four digits")
            }
            text = requested
        }
        let authorization = try authorize(session, located, .type, .enterStake, arguments, store: store)
        try requireFocus(session, on: located)
        try lastMomentGuard(session, arguments)
        try commit(authorization, store: store)
        try SafeInput.type(text)
        Thread.sleep(forTimeInterval: 0.35)
        try checkEffect(session, located, .type, .enterStake, authorization, arguments, store: store, typed: text)
        return result(session, authorization, [
            "performed": true, "channel": "keyboard", "typedDigits": text.count, "element": summary(located.node),
        ])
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

    /// Exactly one element may match. It is read twice, in the capture and
    /// again by itself; the Kit compares the two reads.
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
        var node = match.node
        node.enabled = fresh.enabled
        node.focused = fresh.focused
        node.actions = fresh.actions
        node.frame = fresh.frame
        return Located(node: node, path: match.path, element: element, tree: tree, fresh: fresh)
    }

    /// After a live action its effect must show within about two seconds,
    /// on the same page. If it does not, the run is marked aborted and
    /// nothing further is allowed until it is armed again.
    static func checkEffect(
        _ session: ProbeSession, _ located: Located, _ command: ProbeCommand, _ actionClass: LiveActionClass?,
        _ authorization: Authorization, _ arguments: Arguments, store: StateStore, typed: String?
    ) throws {
        guard session.isLive,
              let expectation = EffectCheck.expectation(
                command: command, actionClass: actionClass, control: located.node, tree: located.tree,
                condition: authorization.reading?.condition ?? .unreadable,
                subject: subjectLookup(origin: Origin.of(session.webAreaURL) ?? "", isLive: true, arguments).policy,
                typed: typed)
        else { return }
        let deadline = Date().addingTimeInterval(EffectCheck.timeout)
        repeat {
            let nowURL = AXBridge.urlString(AXBridge.copy(session.webArea, "AXURL")) ?? ""
            let samePage = Origin.of(nowURL) == Origin.of(session.webAreaURL)
                && URLComponents(string: nowURL)?.path == URLComponents(string: session.webAreaURL)?.path
            let control = expectation.needsPage ? nil : AXBridge.snapshot(located.element, includeValues: true)
            let page = expectation.needsPage ? AXBridge.capture(session.webArea, options: CaptureOptions()).0 : nil
            if EffectCheck.satisfied(expectation, control: control, page: page, samePage: samePage) { return }
            Thread.sleep(forTimeInterval: 0.25)
        } while Date() < deadline
        let reason = "after \(command.rawValue), \(expectation.name) did not show"
        var state = store.loadOrFresh()
        state.abortedReason = reason
        try? store.save(state)
        throw ProbeError.stopped("input was sent, but \(reason); the run is aborted")
    }

    static func lastMomentGuard(_ session: ProbeSession, _ arguments: Arguments) throws {
        if let reason = stopReason(arguments, isLive: session.isLive) { throw ProbeError.stopped(reason) }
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
}
