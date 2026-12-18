import Foundation

/// The only actions the probe may perform on a live subject.
public enum LiveActionClass: String, CaseIterable, Sendable, Codable {
    case addSelection = "add-selection"
    case removeSelection = "remove-selection"
    case toggleSection = "toggle-section"
    case switchTab = "switch-tab"
    case enterStake = "enter-stake"
    case dismissOverlay = "dismiss-overlay"
}

public enum SignedOutState: String, Sendable, Codable {
    case signedOut = "signed-out"
    case signedIn = "signed-in"
    case ambiguous
}

public enum Refusal: String, Equatable, Sendable, Codable, CaseIterable {
    case noActionClass = "no-action-class"
    case refusedControl = "refused-control"
    case secureField = "secure-field"
    case disabled
    case wrongRoleForClass = "wrong-role-for-class"
    case notAStakeField = "not-a-stake-field"
    case notACloseControl = "not-a-close-control"
    case acceptStyleControl = "accept-style-control"
    case notSignedOut = "not-signed-out"
    case fixtureParityMissing = "fixture-parity-missing"
    case targetInvalid = "target-invalid"
    case budgetExhausted = "budget-exhausted"
    case tooSoon = "too-soon"
}

public enum PolicyDecision: Equatable, Sendable {
    case allow
    case refuse(Refusal)
}

/// What the probe knows about the run at the moment before an action.
public struct LiveSession: Equatable, Sendable {
    public var signedOut: SignedOutState
    public var fixtureParityPassed: Bool
    public var targetValid: Bool
    public var actionsTaken: Int
    public var secondsSinceLastAction: Double?

    public init(
        signedOut: SignedOutState,
        fixtureParityPassed: Bool,
        targetValid: Bool,
        actionsTaken: Int,
        secondsSinceLastAction: Double?
    ) {
        self.signedOut = signedOut
        self.fixtureParityPassed = fixtureParityPassed
        self.targetValid = targetValid
        self.actionsTaken = actionsTaken
        self.secondsSinceLastAction = secondsSinceLastAction
    }
}

/// Matches whole-word phrases in accessible text.
public enum PhraseMatcher {
    /// Lowercases, turns every non-alphanumeric run into one space, and pads
    /// with spaces so a phrase can be found on word boundaries.
    public static func normalize(_ text: String) -> String {
        var result = " "
        var lastWasSpace = true
        for scalar in text.lowercased().unicodeScalars {
            if CharacterSet.alphanumerics.contains(scalar) {
                result.unicodeScalars.append(scalar)
                lastWasSpace = false
            } else if scalar == "×" || scalar == "✕" || scalar == "✖" {
                result += lastWasSpace ? "x " : " x "
                lastWasSpace = true
            } else if !lastWasSpace {
                result += " "
                lastWasSpace = true
            }
        }
        if !lastWasSpace { result += " " }
        return result
    }

    public static func contains(_ text: String, anyOf phrases: [String]) -> Bool {
        let haystack = normalize(text)
        return phrases.contains { phrase in
            let needle = normalize(phrase)
            return needle.count > 2 && haystack.contains(needle)
        }
    }

    /// True when the whole text is one of the phrases, ignoring case and
    /// punctuation. Used for one-word controls such as "x" or "ok".
    public static func equals(_ text: String, anyOf phrases: [String]) -> Bool {
        let haystack = normalize(text)
        return phrases.contains { normalize($0) == haystack }
    }
}

public struct LiveActionPolicy: Equatable, Sendable, Codable {
    /// A control whose text holds any of these is never activated or typed
    /// into, whatever a rule claims about it.
    public var refusedPhrases: [String]
    public var stakePhrases: [String]
    public var closePhrases: [String]
    /// Whole-text matches that also count as a close control.
    public var closeExact: [String]
    public var acceptPhrases: [String]
    public var acceptExact: [String]
    public var actionBudget: Int
    public var minimumSecondsBetweenActions: Double
    /// The fixed, small amount typed for `enter-stake`.
    public var stakeAmount: String

    public init(
        refusedPhrases: [String],
        stakePhrases: [String],
        closePhrases: [String],
        closeExact: [String],
        acceptPhrases: [String],
        acceptExact: [String],
        actionBudget: Int,
        minimumSecondsBetweenActions: Double,
        stakeAmount: String
    ) {
        self.refusedPhrases = refusedPhrases
        self.stakePhrases = stakePhrases
        self.closePhrases = closePhrases
        self.closeExact = closeExact
        self.acceptPhrases = acceptPhrases
        self.acceptExact = acceptExact
        self.actionBudget = actionBudget
        self.minimumSecondsBetweenActions = minimumSecondsBetweenActions
        self.stakeAmount = stakeAmount
    }

    public static let standard = LiveActionPolicy(
        refusedPhrases: [
            "place bet", "place bets", "place a bet", "place wager", "place wagers",
            "submit bet", "confirm bet", "confirm wager", "bet now",
            "log in", "login", "sign in", "signin",
            "sign up", "signup", "join now", "register", "create account", "create an account",
            "deposit", "withdraw", "withdrawal", "add funds", "cash out", "cashout",
            "payment", "wallet", "checkout", "card number", "password", "forgot",
            "verify", "verification", "identity", "date of birth", "social security",
            "location", "geolocation",
        ],
        stakePhrases: ["stake", "wager", "wager amount", "bet amount", "risk", "amount"],
        closePhrases: [
            "close", "dismiss", "no thanks", "no thank you", "not now", "maybe later",
            "decline", "reject", "skip", "cancel", "hide",
        ],
        closeExact: ["x"],
        acceptPhrases: [
            "accept", "agree", "allow", "claim", "join", "opt in", "get offer",
            "get started", "play now", "continue", "confirm", "sign up", "bet now",
            "deposit", "enable", "turn on", "subscribe",
        ],
        acceptExact: ["ok", "okay", "yes", "got it"],
        actionBudget: 12,
        minimumSecondsBetweenActions: 1.5,
        stakeAmount: "1")

    /// Decides whether one action on one control may proceed.
    ///
    /// The check uses what the accessibility tree says about the control at
    /// this moment, not what a rule declared when it was written.
    public func decide(
        actionClass: LiveActionClass?,
        control: AXNode,
        session: LiveSession
    ) -> PolicyDecision {
        guard let actionClass else { return .refuse(.noActionClass) }
        guard session.targetValid else { return .refuse(.targetInvalid) }
        guard session.signedOut == .signedOut else { return .refuse(.notSignedOut) }
        guard session.fixtureParityPassed else { return .refuse(.fixtureParityMissing) }
        guard session.actionsTaken < actionBudget else { return .refuse(.budgetExhausted) }
        if let gap = session.secondsSinceLastAction, gap < minimumSecondsBetweenActions {
            return .refuse(.tooSoon)
        }

        if control.isSecure { return .refuse(.secureField) }
        if control.enabled == false { return .refuse(.disabled) }

        let text = control.descriptiveText()
        if PhraseMatcher.contains(text, anyOf: refusedPhrases) {
            return .refuse(.refusedControl)
        }

        switch actionClass {
        case .enterStake:
            guard control.isTextEntry else { return .refuse(.wrongRoleForClass) }
            guard PhraseMatcher.contains(text, anyOf: stakePhrases) else {
                return .refuse(.notAStakeField)
            }
        case .dismissOverlay:
            guard !control.isTextEntry else { return .refuse(.wrongRoleForClass) }
            if PhraseMatcher.contains(text, anyOf: acceptPhrases)
                || PhraseMatcher.equals(text, anyOf: acceptExact)
            {
                return .refuse(.acceptStyleControl)
            }
            // An icon-only close control has no text to check, which is the
            // usual barrier. A reviewed rule declaring it the close control
            // is then the identification. Any control that does carry text
            // must read as a close control.
            let hasText = !PhraseMatcher.normalize(text).trimmingCharacters(in: .whitespaces).isEmpty
            guard !hasText
                || PhraseMatcher.contains(text, anyOf: closePhrases)
                || PhraseMatcher.equals(text, anyOf: closeExact)
            else {
                return .refuse(.notACloseControl)
            }
        case .addSelection, .removeSelection, .toggleSection, .switchTab:
            guard !control.isTextEntry else { return .refuse(.wrongRoleForClass) }
        }
        return .allow
    }
}

/// Phrases that tell a signed-out page from a signed-in one, declared per
/// subject from observation.
public struct SubjectMarkers: Equatable, Sendable, Codable {
    /// At least one interactive control must carry one of these.
    public var signedOutAny: [String]
    /// No interactive control may carry one of these.
    public var signedInAny: [String]

    public init(signedOutAny: [String], signedInAny: [String]) {
        self.signedOutAny = signedOutAny
        self.signedInAny = signedInAny
    }

    public static let generic = SubjectMarkers(
        signedOutAny: ["log in", "login", "sign in"],
        signedInAny: ["log out", "logout", "sign out", "my account", "account menu"])

    /// Looks only at interactive controls, so marketing copy that mentions an
    /// account or a deposit does not look like a signed-in session.
    public func evaluate(_ tree: AXNode) -> SignedOutState {
        let controls = tree.all { $0.isInteractive }.map { $0.node.descriptiveText(limit: 120) }
        if controls.contains(where: { PhraseMatcher.contains($0, anyOf: signedInAny) }) {
            return .signedIn
        }
        if controls.contains(where: { PhraseMatcher.contains($0, anyOf: signedOutAny) }) {
            return .signedOut
        }
        return .ambiguous
    }
}
