import Foundation

/// The commands that send input.
public enum ProbeCommand: String, Equatable, Sendable, CaseIterable {
    case press, click, key, type
    case tabTo = "tab-to"
}

/// Everything the CLI gathers before an input command. Values only: the
/// decision is made from these and nothing else.
public struct ActionFacts: Sendable {
    public var command: ProbeCommand
    /// `--action-class`. `type` is always `enter-stake`; `tab-to` has none.
    public var actionClass: LiveActionClass?
    /// The captured web area the control was found in.
    public var tree: AXNode
    /// The control's child-index path in `tree`.
    public var path: [Int]
    /// The control as captured.
    public var control: AXNode
    /// The control read again by itself, or nil when no second read is made.
    public var fresh: AXNode?
    /// The URL the session opened on. It decides fixture or live.
    public var openedURL: String
    /// `--expect-path`.
    public var expectedPath: String?
    /// The reviewed policy, looked up at its fixed place for a live origin.
    public var subject: SubjectLookup
    /// Nil when the fixture parity evidence holds.
    public var parity: ParityFailure?
    public var state: RunStateLoad
    public var observation: TargetObservation
    public var pin: TargetPin
    /// Why an emergency stop is in force, if one is.
    public var stopReason: String?
    /// Seconds since 1970.
    public var now: Double

    public init(
        command: ProbeCommand, actionClass: LiveActionClass?, tree: AXNode, path: [Int], control: AXNode,
        fresh: AXNode?, openedURL: String, expectedPath: String?, subject: SubjectLookup, parity: ParityFailure?,
        state: RunStateLoad, observation: TargetObservation, pin: TargetPin, stopReason: String?, now: Double
    ) {
        self.command = command
        self.actionClass = actionClass
        self.tree = tree
        self.path = path
        self.control = control
        self.fresh = fresh
        self.openedURL = openedURL
        self.expectedPath = expectedPath
        self.subject = subject
        self.parity = parity
        self.state = state
        self.observation = observation
        self.pin = pin
        self.stopReason = stopReason
        self.now = now
    }

    public var isLive: Bool { !Origin.isLoopbackFixture(openedURL) }
}

/// Why an input command may not proceed.
public enum AuthorizationFailure: Equatable, Sendable {
    case stopped(String)
    case target(String)
    case pin(PinFailure)
    case condition(String)
    case refused(Refusal)
    /// The run state cannot be read, parsed, or written, or was never armed.
    case state(String)

    public var description: String {
        switch self {
        case .stopped(let text): return "stopped: \(text)"
        case .target(let text): return "target: \(text)"
        case .pin(let failure): return "target-invalid: \(failure.rawValue)"
        case .condition(let text): return "page-condition: \(text)"
        case .refused(let refusal): return "refused: \(refusal.rawValue)"
        case .state(let text): return "run-state: \(text)"
        }
    }
}

/// How the page reads, computed once per capture.
public struct PageReading: Equatable, Sendable {
    public var condition: PageCondition
    public var signedOut: SignedOutState

    public init(condition: PageCondition, signedOut: SignedOutState) {
        self.condition = condition
        self.signedOut = signedOut
    }

    /// A live page is read against its policy; a fixture page by the
    /// fixture classifier and is taken as signed out (a fixture has no
    /// account). A live page with no policy cannot be judged.
    public static func read(_ tree: AXNode, isLive: Bool, subject: SubjectPolicy?) -> PageReading {
        guard isLive else { return PageReading(condition: PageClassifier.standard.classify(tree), signedOut: .signedOut) }
        guard let subject else {
            return PageReading(condition: .unreadable, signedOut: SignedOutEvaluator.evaluate(tree, subject: nil))
        }
        return PageReading(
            condition: PageClassifier.standard.classifyLive(tree, subject: subject),
            signedOut: SignedOutEvaluator.evaluate(tree, subject: subject))
    }
}

public struct Authorization: Sendable {
    /// Nil when the input may be sent.
    public var failure: AuthorizationFailure?
    public var reading: PageReading?
    public var isLive: Bool
    /// The state to write. When the input is allowed it already counts the
    /// action: write it before the input is sent, and send nothing if the
    /// write fails. When the run stopped it records why.
    public var state: RunState?
    public var subjectSHA256: String?

    public var allowed: Bool { failure == nil }
}

/// Decides whether one input command may send its input. The CLI gathers
/// the facts and performs the result; nothing else decides.
public enum ActionAuthorizer {
    /// The policy a command is judged by: the standard one on a live
    /// subject, a fixture matrix's budget and pace on a loopback page.
    public static func policy(isLive: Bool) -> LiveActionPolicy {
        var policy = LiveActionPolicy.standard
        if !isLive {
            policy.actionBudget = 2000
            policy.dailyCap = Int.max
            policy.minimumSecondsBetweenActions = 0.25
        }
        return policy
    }

    public static func authorize(_ facts: ActionFacts, reading precomputed: PageReading? = nil) -> Authorization {
        let isLive = facts.isLive
        var result = Authorization(failure: nil, reading: nil, isLive: isLive, state: nil, subjectSHA256: facts.subject.sha256)
        func fail(_ failure: AuthorizationFailure, state: RunState? = nil) -> Authorization {
            result.failure = failure
            result.state = state
            return result
        }

        // An emergency stop, then the run state.
        if let reason = facts.stopReason { return fail(.stopped(reason)) }
        var state: RunState
        switch facts.state {
        case .loaded(let loaded): state = loaded
        case .missing:
            // A live run starts with `arm`; a fixture's state may be fresh.
            if isLive { return fail(.state("no run state for this origin: arm first")) }
            state = RunState()
        case .unreadable(let why):
            if isLive { return fail(.state(why)) }
            state = RunState()
        }
        if let aborted = state.abortedReason {
            return fail(.stopped("an earlier action aborted this run: \(aborted)"))
        }

        // The reviewed policy and the declared page.
        let subject = facts.subject.policy
        if isLive, subject == nil { return fail(.refused(.noSubjectPolicy)) }
        let openedOrigin = Origin.of(facts.openedURL) ?? ""
        if isLive {
            guard let expected = facts.expectedPath, subject?.paths.contains(expected) == true else {
                return fail(.pin(.offPath))
            }
        }

        // The pinned target, compared against the one origin the session
        // opened on. On a live subject every command needs the browser in
        // front, `press` included.
        var pin = facts.pin
        pin.allowedOrigins = [openedOrigin]
        pin.expectedPath = facts.expectedPath
        let forInput = isLive || facts.command != .press
        if let failure = TargetGuard.check(pin: pin, observation: facts.observation, forInput: forInput) {
            return fail(.pin(failure))
        }
        if let fresh = facts.fresh, !SecondRead.same(facts.control, fresh) {
            return fail(.target("the element changed between capture and action"))
        }

        // The page.
        let reading = precomputed ?? PageReading.read(facts.tree, isLive: isLive, subject: subject)
        result.reading = reading
        switch reading.condition {
        case .challenge, .gate, .unreadable, .unexpected, .undeclaredDialog:
            let name = reading.condition.stopName ?? "unreadable"
            if isLive, reading.condition.abortsLiveRun {
                // Stop the run: nothing more until it is armed again.
                var stopped = state
                stopped.abortedReason = "the page read \(name)"
                return fail(.condition(name), state: stopped)
            }
            return fail(.condition(name))
        case .overlay(let facts2):
            // While an overlay is up, only its own controls may be acted on.
            // On a fixture, what it does not cover may wait for nothing.
            let inside = facts.path.starts(with: facts2.containerPath)
            if !inside, isLive || facts2.covers(facts.control) {
                return fail(.condition("overlay-present"))
            }
        case .clear:
            break
        }

        // Signed out, as read now, or as read before a declared modal hid
        // the marker, for its declared close control only.
        let pathname = URLComponents(string: facts.openedURL)?.path ?? ""
        var signedOut = reading.signedOut
        if isLive, signedOut == .signedOut {
            state.verification = SignedOutVerification(origin: openedOrigin, path: pathname, at: facts.now)
        } else if isLive, signedOut == .ambiguous, facts.actionClass == .dismissOverlay,
                  facts.command != .type, facts.command != .tabTo,
                  case .overlay(let overlay) = reading.condition, overlay.declared,
                  overlay.closeControlPath == facts.path,
                  state.verificationHolds(origin: openedOrigin, path: pathname, now: facts.now)
        {
            signedOut = .signedOut
        }

        let policy = policy(isLive: isLive)
        let session = LiveSession(
            signedOut: signedOut,
            fixtureParityPassed: !isLive || facts.parity == nil,
            targetValid: true,
            actionsTaken: state.actionsTaken,
            secondsSinceLastAction: state.secondsSinceLastAction(now: facts.now),
            dailyActionsTaken: isLive ? state.dailyCount(now: facts.now) : 0)

        switch facts.command {
        case .tabTo:
            // Tab only moves focus, so no class is judged, but the run is.
            if isLive, session.signedOut != .signedOut { return fail(.refused(.notSignedOut)) }
            if !session.fixtureParityPassed { return fail(.refused(.fixtureParityMissing)) }
            if session.actionsTaken >= policy.actionBudget { return fail(.refused(.budgetExhausted)) }
            if session.dailyActionsTaken >= policy.dailyCap { return fail(.refused(.dailyCapReached)) }
            if let gap = session.secondsSinceLastAction, gap < policy.minimumSecondsBetweenActions {
                return fail(.refused(.tooSoon))
            }
        case .press, .click, .key, .type:
            let actionClass = facts.command == .type ? .enterStake : facts.actionClass
            let context = ActionContext(
                tree: facts.tree, path: facts.path, control: facts.control, condition: reading.condition,
                isLive: isLive, subject: subject)
            let decision = facts.command == .key
                ? policy.decideKey(actionClass: actionClass, context: context, session: session)
                : policy.decide(actionClass: actionClass, context: context, session: session)
            if case .refuse(let refusal) = decision { return fail(.refused(refusal)) }
            // Typing adds to what a field holds: it must hold nothing.
            if facts.command == .type, !facts.control.isEmptyField { return fail(.refused(.fieldNotEmpty)) }
        }

        state.recordAction(now: facts.now)
        result.state = state
        return result
    }
}

extension AXNode {
    /// A text field with no value and no text in it other than its own
    /// placeholder.
    public var isEmptyField: Bool {
        guard (value ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        let placeholder = placeholder?.trimmingCharacters(in: .whitespacesAndNewlines)
        return first(where: { node in
            guard node.role == "AXStaticText", let text = node.text?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !text.isEmpty
            else { return false }
            return text != placeholder
        }) == nil
    }
}
