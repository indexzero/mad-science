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
    case acceptStyleControl = "accept-style-control"
    case secureField = "secure-field"
    case disabled
    case wrongRoleForClass = "wrong-role-for-class"
    /// The control could not be positively identified as what the class acts on.
    case notIdentified = "not-identified"
    /// Part of the control's text could not be read, so it cannot be judged.
    case unverifiable
    case notAStakeField = "not-a-stake-field"
    case notACloseControl = "not-a-close-control"
    case notInOverlay = "not-in-overlay"
    case notTheCloseControl = "not-the-close-control"
    case noSubjectPolicy = "no-subject-policy"
    case classNotDeclared = "class-not-declared"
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

/// Matches whole words and whole-word phrases in accessible text.
public enum PhraseMatcher {
    /// Glyphs that mean "close" on their own.
    public static let closeGlyphs: Set<String> = ["×", "✕", "✖", "✗", "✘", "❌", "⨯", "╳", "x", "X"]

    /// Lowercases, drops apostrophes so "you're" and "youre" are one word,
    /// turns every other non-alphanumeric run into one space, and pads with
    /// spaces so a phrase can be found on word boundaries.
    public static func normalize(_ text: String) -> String {
        var result = " "
        var lastWasSpace = true
        for scalar in text.lowercased().unicodeScalars {
            if scalar == "'" || scalar == "\u{2019}" || scalar == "\u{2018}" { continue }
            // A soft hyphen or a zero-width character inside a word does not
            // make it two words.
            if scalar.properties.generalCategory == .format { continue }
            if CharacterSet.alphanumerics.contains(scalar) {
                result.unicodeScalars.append(scalar)
                lastWasSpace = false
            } else if !lastWasSpace {
                result += " "
                lastWasSpace = true
            }
        }
        if !lastWasSpace { result += " " }
        return result
    }

    public static func words(_ text: String) -> [String] {
        normalize(text).split(separator: " ").map(String.init)
    }

    public static func contains(_ text: String, anyOf phrases: [String]) -> Bool {
        let haystack = normalize(text)
        return phrases.contains { phrase in
            let needle = normalize(phrase)
            return needle.count > 2 && haystack.contains(needle)
        }
    }

    /// The whole text is one of the phrases.
    public static func equals(_ text: String, anyOf phrases: [String]) -> Bool {
        let haystack = normalize(text)
        return haystack.count > 2 && phrases.contains { normalize($0) == haystack }
    }

    /// The text is one of the phrases, or begins with one and goes on only
    /// with words from `tail`. "Close dialog" passes with "dialog" in the
    /// tail; "Close the deal" does not, because "deal" is not.
    public static func equalsOrStartsWith(_ text: String, anyOf phrases: [String], tail: Set<String>) -> Bool {
        let all = words(text)
        guard !all.isEmpty else { return false }
        return phrases.contains { phrase in
            let lead = words(phrase)
            guard !lead.isEmpty, all.count >= lead.count, Array(all.prefix(lead.count)) == lead else { return false }
            return all.dropFirst(lead.count).allSatisfy(tail.contains)
        }
    }

    /// True when one word mixes Latin letters with Greek or Cyrillic ones,
    /// as a lookalike spelling of an English word does. Such text cannot be
    /// read reliably, so nothing is decided from it.
    public static func hasMixedScriptWord(_ text: String) -> Bool {
        for word in text.split(whereSeparator: { !$0.isLetter }) {
            var latin = false
            var other = false
            for scalar in word.unicodeScalars {
                switch scalar.value {
                case 0x41...0x5A, 0x61...0x7A, 0xC0...0x24F: latin = true
                case 0x370...0x3FF, 0x400...0x52F, 0x1F00...0x1FFF: other = true
                default: break
                }
            }
            if latin && other { return true }
        }
        return false
    }

    /// The text opens with one of the phrases, on word boundaries.
    public static func startsWith(_ text: String, anyOf phrases: [String]) -> Bool {
        let haystack = normalize(text)
        return phrases.contains { phrase in
            let needle = normalize(phrase)
            return needle.count > 2 && haystack.hasPrefix(needle)
        }
    }

    /// Splits markup identifiers ("btn-login", "placeBet") into words.
    public static func markupWords(_ identifier: String) -> String {
        var out = ""
        var previousLower = false
        for character in identifier {
            if character.isUppercase, previousLower { out.append(" ") }
            out.append(character.isLetter || character.isNumber ? character : " ")
            previousLower = character.isLowercase
        }
        return out
    }
}

/// Everything the policy can read about a control, and whether it could read
/// all of it. A control whose text was cut off cannot be judged.
public struct PolicyText: Equatable, Sendable {
    /// Names, descriptions, values, and descendant text, each string once.
    public var content: String
    /// Role descriptions. A page can set one, so a refusal reads them, but
    /// "button" is not part of what a control is called.
    public var roles: String
    /// DOM identifier, classes, and a link's path, as words.
    public var markup: String
    /// False when a capture cap, a truncation, or the read budget hid text.
    public var complete: Bool
    /// True when no name, description, value, or text exists anywhere in the
    /// control, judged on the raw strings before any normalization.
    public var isTextless: Bool

    public var everything: String { content + " " + roles + " " + markup }
}

extension AXNode {
    /// True when a capture cap removed part of this node's subtree.
    public var subtreeTruncated: Bool {
        truncated || children.contains { $0.subtreeTruncated }
    }

    /// Reads the whole subtree, to any depth, for the policy.
    public func policyText(limit: Int = 8000) -> PolicyText {
        var content: [String] = []
        var seen: Set<String> = []
        var roles: Set<String> = []
        var markup: [String] = []
        var remaining = limit
        var complete = true
        var sawText = false

        func visit(_ node: AXNode) {
            if node.truncated { complete = false }
            for candidate in [node.label, node.title, node.help, node.text, node.placeholder, node.value] {
                guard let candidate else { continue }
                let trimmed = candidate.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !trimmed.isEmpty else { continue }
                sawText = true
                // A name repeated as title, description, and child text is
                // one name.
                guard seen.insert(trimmed).inserted else { continue }
                if remaining <= 0 {
                    complete = false
                    continue
                }
                let piece = String(trimmed.prefix(remaining))
                if piece.count < trimmed.count { complete = false }
                content.append(piece)
                remaining -= piece.count
            }
            if let described = node.roleDescription?.trimmingCharacters(in: .whitespacesAndNewlines),
               !described.isEmpty
            {
                if described.count > 200 { complete = false }
                roles.insert(String(described.prefix(200)))
            }
            if let id = node.domIdentifier { markup.append(PhraseMatcher.markupWords(id)) }
            for name in node.domClasses ?? [] { markup.append(PhraseMatcher.markupWords(name)) }
            if node.role == "AXLink", let url = node.url, let path = URLComponents(string: url)?.path {
                markup.append(PhraseMatcher.markupWords(path))
            }
            for child in node.children { visit(child) }
        }
        visit(self)
        return PolicyText(
            content: content.joined(separator: " "),
            roles: roles.sorted().joined(separator: " "),
            markup: markup.joined(separator: " "),
            complete: complete,
            isTextless: !sawText)
    }
}

/// What a live subject declares about itself, written from observation and
/// reviewed. Without one, nothing may be done on a live origin.
public struct SubjectPolicy: Equatable, Sendable, Codable {
    public var version: Int
    /// The one exact origin this policy speaks for.
    public var origin: String
    /// A signed-out page has an interactive control whose DOM id is one of
    /// these,
    public var signedOutIDs: [String]
    /// or whose whole name is one of these. A name that merely contains the
    /// words does not count.
    public var signedOutNames: [String]
    /// When set, that control must sit in this landmark.
    public var signedOutLandmark: String?
    /// Further phrases that mean signed in on this site, in any node.
    public var signedInPhrases: [String]
    /// For each action class, the DOM classes of the controls it may act on.
    public var classes: [String: [String]]
    /// The exact pathnames on which input is allowed.
    public var paths: [String]

    public init(
        version: Int = 1,
        origin: String,
        signedOutIDs: [String] = [],
        signedOutNames: [String] = [],
        signedOutLandmark: String? = nil,
        signedInPhrases: [String] = [],
        classes: [String: [String]],
        paths: [String]
    ) {
        self.version = version
        self.origin = origin
        self.signedOutIDs = signedOutIDs
        self.signedOutNames = signedOutNames
        self.signedOutLandmark = signedOutLandmark
        self.signedInPhrases = signedInPhrases
        self.classes = classes
        self.paths = paths
    }

    enum CodingKeys: String, CodingKey {
        case version, origin, signedOutIDs, signedOutNames, signedOutLandmark, signedInPhrases, classes, paths
    }

    /// The origin, the classes, and the paths must be written out. A file
    /// that names an action class the probe does not have is not a policy.
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        version = try values.decode(Int.self, forKey: .version)
        origin = try values.decode(String.self, forKey: .origin)
        signedOutIDs = try values.decodeIfPresent([String].self, forKey: .signedOutIDs) ?? []
        signedOutNames = try values.decodeIfPresent([String].self, forKey: .signedOutNames) ?? []
        signedOutLandmark = try values.decodeIfPresent(String.self, forKey: .signedOutLandmark)
        signedInPhrases = try values.decodeIfPresent([String].self, forKey: .signedInPhrases) ?? []
        classes = try values.decode([String: [String]].self, forKey: .classes)
        paths = try values.decode([String].self, forKey: .paths)
        guard version == 1 else {
            throw DecodingError.dataCorruptedError(
                forKey: .version, in: values, debugDescription: "unknown subject policy version")
        }
        for key in classes.keys where LiveActionClass(rawValue: key) == nil || key == LiveActionClass.dismissOverlay.rawValue {
            throw DecodingError.dataCorruptedError(
                forKey: .classes, in: values, debugDescription: "\(key) is not a class a subject may declare")
        }
        guard Origin.of(origin) == origin else {
            throw DecodingError.dataCorruptedError(
                forKey: .origin, in: values, debugDescription: "the origin is not an exact origin")
        }
        guard paths.allSatisfy({ $0.hasPrefix("/") && !$0.contains("?") && !$0.contains("#") && !$0.contains("*") }) else {
            throw DecodingError.dataCorruptedError(
                forKey: .paths, in: values, debugDescription: "each path is one exact pathname")
        }
    }

    public func declares(_ actionClass: LiveActionClass, for control: AXNode) -> Bool {
        let declared = classes[actionClass.rawValue] ?? []
        return !declared.isEmpty && (control.domClasses ?? []).contains { declared.contains($0) }
    }
}

/// Decides whether a page is signed in, signed out, or not provably either.
public enum SignedOutEvaluator {
    /// Any of these, anywhere on the page, means signed in.
    public static let signedInPhrases = [
        "log out", "logout", "sign out", "signout", "sign off", "my account",
    ]
    /// A control whose whole name is one of these means signed in.
    public static let signedInControlNames = [
        "account", "deposit", "withdraw", "cash out", "cashout", "balance", "wallet",
        "my wallet", "my profile", "profile",
    ]

    /// With no subject policy the answer is never "signed out": that takes a
    /// declared marker. A truncated capture is never "signed out" either.
    public static func evaluate(_ tree: AXNode, subject: SubjectPolicy?) -> SignedOutState {
        var signedIn = false
        var signedOutMarker = false
        let wantedNames = (subject?.signedOutNames ?? []).map(PhraseMatcher.normalize)
        let extra = subject?.signedInPhrases ?? []

        func visit(_ node: AXNode, landmark: String?) {
            var here = landmark
            if let subrole = node.subrole, subrole.hasPrefix("AXLandmark") { here = subrole }
            for candidate in [node.label, node.title, node.text] {
                guard let candidate, !candidate.isEmpty else { continue }
                if PhraseMatcher.contains(candidate, anyOf: signedInPhrases + extra) { signedIn = true }
            }
            let name = node.name
            // Text in the page banner that is an amount of money and nothing
            // else is an account balance, whatever kind of node holds it.
            if here == "AXLandmarkBanner" {
                for candidate in [node.label, node.title, node.text] {
                    guard let candidate else { continue }
                    if candidate.range(
                        of: #"^\s*[$£€]\s?\d[\d,]*(\.\d{1,2})?\s*$"#, options: .regularExpression) != nil
                    {
                        signedIn = true
                    }
                }
            }
            if node.isInteractive, !name.isEmpty {
                if PhraseMatcher.equals(name, anyOf: signedInControlNames) { signedIn = true }
                // A control in the banner that shows money is a balance too.
                if here == "AXLandmarkBanner", name.range(of: #"[$£€]\s?\d"#, options: .regularExpression) != nil {
                    signedIn = true
                }
            }
            if node.isInteractive, subject?.signedOutLandmark == nil || subject?.signedOutLandmark == here {
                if !name.isEmpty, wantedNames.contains(PhraseMatcher.normalize(name)) { signedOutMarker = true }
                if let id = node.domIdentifier, subject?.signedOutIDs.contains(id) == true { signedOutMarker = true }
            }
            for child in node.children { visit(child, landmark: here) }
        }
        visit(tree, landmark: nil)

        if signedIn { return .signedIn }
        if tree.subtreeTruncated { return .ambiguous }
        return signedOutMarker ? .signedOut : .ambiguous
    }
}

/// Everything `decide` needs to judge one action on one control.
public struct ActionContext: Sendable {
    public var control: AXNode
    /// The control's child-index path from the web area.
    public var path: [Int]
    public var condition: PageCondition
    /// False for a local fixture, true for anything else.
    public var isLive: Bool
    public var subject: SubjectPolicy?

    public init(control: AXNode, path: [Int], condition: PageCondition, isLive: Bool, subject: SubjectPolicy?) {
        self.control = control
        self.path = path
        self.condition = condition
        self.isLive = isLive
        self.subject = subject
    }
}

/// How a control qualifies as an overlay's close control, if it does.
public struct CloseCandidate: Equatable, Sendable {
    public var qualifies: Bool
    /// It has no text of any kind and is judged by role, size, and markup.
    public var textless: Bool
    /// Its name is a close glyph or begins "close" or "dismiss", as opposed
    /// to a decline such as "No thanks".
    public var explicit: Bool

    public static let no = CloseCandidate(qualifies: false, textless: false, explicit: false)
}

public struct LiveActionPolicy: Equatable, Sendable, Codable {
    /// Whole words that mark a control the probe never acts on.
    public var refusedWords: [String]
    /// Phrases that mark one.
    public var refusedPhrases: [String]
    /// A control whose whole text is one of these is one too. "Bet slip" is
    /// a section; "Bet" alone is a button that places one.
    public var refusedExact: [String]
    /// Accept, claim, and consent controls. Refused under every class.
    public var acceptPhrases: [String]
    public var acceptExact: [String]
    public var stakePhrases: [String]
    /// A close control's name begins with one of these.
    public var explicitClosePhrases: [String]
    /// Or is a decline that begins with one of these.
    public var declinePhrases: [String]
    /// The only words that may follow a close or decline phrase.
    public var closeTailWords: [String]
    public var removeWords: [String]
    public var actionBudget: Int
    public var minimumSecondsBetweenActions: Double
    /// The fixed, small amount typed for `enter-stake`.
    public var stakeAmount: String
    /// The largest side, in points, of a textless close control.
    public var iconSizeLimit: Double

    public static let standard = LiveActionPolicy(
        refusedWords: [
            "place", "placebet", "submit", "confirm", "lock", "wager", "wagers",
            "deposit", "deposits", "withdraw", "withdrawal", "withdrawals",
            "pay", "payment", "payments", "paypal", "billing", "cashier", "card",
            "fund", "funds", "money", "wallet", "checkout", "cashout",
            "login", "logout", "signin", "signup", "signout", "register", "registration",
            "join", "account", "password", "forgot",
            "verify", "verification", "identity", "age", "birthday", "birth", "ssn",
            "eligibility", "locate", "location", "geolocation",
            "claim", "bonus", "enroll", "redeem", "activate", "subscribe", "trial",
            "buy", "purchase", "cash", "bank", "banking", "transfer", "member", "membership",
            "verified", "kyc", "geolocate",
        ],
        refusedPhrases: [
            "log in", "log me in", "log out", "sign in", "sign up", "sign me up", "sign out",
            "sign off", "get started", "play now", "bet now", "apple pay", "add money",
            "cash out", "upload id", "21 or older", "im 21", "i am 21", "social security",
            "date of birth", "opt in", "top up", "id check", "responsible gaming", "self exclusion",
        ],
        refusedExact: ["bet", "bets"],
        acceptPhrases: [
            "accept", "agree", "allow", "opt in", "get offer", "get started", "play now",
            "continue", "enable", "turn on", "apply",
        ],
        acceptExact: ["ok", "okay", "yes", "got it"],
        stakePhrases: ["stake", "wager amount", "bet amount", "wager"],
        explicitClosePhrases: ["close", "dismiss"],
        declinePhrases: [
            "no thanks", "no thank you", "not now", "maybe later", "decline", "reject", "hide",
        ],
        closeTailWords: [
            "dialog", "modal", "popup", "pop", "up", "window", "banner", "overlay", "message",
            "notification", "panel", "this", "the", "promotion", "promo", "offer", "ad",
            "advertisement", "alert", "menu", "drawer", "sheet", "icon", "button", "all",
            "cookie", "cookies",
        ],
        removeWords: ["remove", "delete"],
        actionBudget: 12,
        minimumSecondsBetweenActions: 1.5,
        stakeAmount: "1",
        iconSizeLimit: 64)

    static let pressRoles: Set<String> = ["AXButton", "AXGroup", "AXImage", "AXCell", "AXStaticText"]
    static let closeRoles: Set<String> = ["AXButton", "AXGroup", "AXImage"]
    static let stakeRoles: Set<String> = ["AXTextField", "AXComboBox"]

    /// True when the text marks a control the probe never acts on.
    ///
    /// - Parameter asStakeField: a text field may be called "Wager"; a button
    ///   may not. The stake words are lifted for a text field only.
    public func isRefused(_ text: PolicyText, asStakeField: Bool = false) -> Bool {
        let all = text.everything
        let words = Set(PhraseMatcher.words(all))
        var refused = refusedWords
        if asStakeField {
            let lifted = Set(stakePhrases.flatMap(PhraseMatcher.words))
            refused.removeAll(where: lifted.contains)
        }
        if refused.contains(where: words.contains) { return true }
        if PhraseMatcher.contains(all, anyOf: refusedPhrases) { return true }
        if PhraseMatcher.equals(text.content, anyOf: refusedExact) { return true }
        // "Bet $10 to win $21", "Bet $5, Get $200": an amount to stake.
        if text.content.range(of: #"(?i)\bbet\s*[$£€]?\s*\d"#, options: .regularExpression) != nil { return true }
        return false
    }

    public func isAcceptStyle(_ text: PolicyText) -> Bool {
        PhraseMatcher.contains(text.everything, anyOf: acceptPhrases)
            || PhraseMatcher.equals(text.content, anyOf: acceptExact)
    }

    static func hasPrice(_ text: String) -> Bool {
        text.range(of: #"[+\-−]?\d+([.,]\d+)?"#, options: .regularExpression) != nil
    }

    /// Whether a control qualifies as the close control of an overlay. The
    /// page classifier picks with this same rule.
    public func closeCandidate(_ control: AXNode) -> CloseCandidate {
        let text = control.policyText()
        guard text.complete, !control.isSecure, !control.isTextEntry else { return .no }
        guard !PhraseMatcher.hasMixedScriptWord(text.everything) else { return .no }
        // A button, or a pressable group or image. Never a link, a checkbox,
        // a radio button, a pop-up button, or a menu item, and nothing that
        // goes somewhere.
        guard Self.closeRoles.contains(control.role), control.url == nil else { return .no }
        guard control.actions.contains("AXPress"), control.enabled != false else { return .no }
        if isRefused(text) || isAcceptStyle(text) { return .no }

        if text.isTextless {
            // No name, description, value, or text anywhere in it: it must
            // at least be the size of an icon.
            guard let frame = control.frame, !frame.isEmpty,
                  frame.width <= iconSizeLimit, frame.height <= iconSizeLimit
            else { return CloseCandidate(qualifies: false, textless: true, explicit: false) }
            return CloseCandidate(qualifies: true, textless: true, explicit: false)
        }
        // A symbol is text. Only the listed close glyphs mean "close".
        if PhraseMatcher.closeGlyphs.contains(text.content.trimmingCharacters(in: .whitespacesAndNewlines)) {
            return CloseCandidate(qualifies: true, textless: false, explicit: true)
        }
        // Otherwise the name is a close or decline phrase, alone or followed
        // only by words such as "dialog" or "offer". "Close the deal",
        // "Close account", and "Not now, take me to the offer" do not pass.
        let tail = Set(closeTailWords)
        if PhraseMatcher.equalsOrStartsWith(text.content, anyOf: explicitClosePhrases, tail: tail) {
            return CloseCandidate(qualifies: true, textless: false, explicit: true)
        }
        if PhraseMatcher.equalsOrStartsWith(text.content, anyOf: declinePhrases, tail: tail) {
            return CloseCandidate(qualifies: true, textless: false, explicit: false)
        }
        return .no
    }

    /// Decides whether one action on one control may proceed.
    ///
    /// Every class is identified positively: the control has to look like
    /// what the class acts on. A control whose text could not be read in
    /// full, or that reads as a consequential control under any class, is
    /// refused whatever a rule or a runner says about it.
    public func decide(
        actionClass: LiveActionClass?,
        context: ActionContext,
        session: LiveSession
    ) -> PolicyDecision {
        guard let actionClass else { return .refuse(.noActionClass) }
        guard session.targetValid else { return .refuse(.targetInvalid) }
        if context.isLive, context.subject == nil { return .refuse(.noSubjectPolicy) }
        guard session.signedOut == .signedOut else { return .refuse(.notSignedOut) }
        guard session.fixtureParityPassed else { return .refuse(.fixtureParityMissing) }
        guard session.actionsTaken < actionBudget else { return .refuse(.budgetExhausted) }
        if let gap = session.secondsSinceLastAction, gap < minimumSecondsBetweenActions {
            return .refuse(.tooSoon)
        }

        let control = context.control
        if control.isSecure { return .refuse(.secureField) }
        if control.enabled == false { return .refuse(.disabled) }

        let text = control.policyText()
        guard text.complete, !PhraseMatcher.hasMixedScriptWord(text.everything) else {
            return .refuse(.unverifiable)
        }
        let stakeField = actionClass == .enterStake && Self.stakeRoles.contains(control.role)
        if isRefused(text, asStakeField: stakeField) { return .refuse(.refusedControl) }
        if isAcceptStyle(text) { return .refuse(.acceptStyleControl) }

        // On a live subject the control's own markup must be one the
        // subject's reviewed policy declares for this class.
        if context.isLive, actionClass != .dismissOverlay,
           context.subject?.declares(actionClass, for: control) != true
        {
            return .refuse(.classNotDeclared)
        }

        switch actionClass {
        case .addSelection:
            guard !control.isTextEntry, control.role != "AXLink" else { return .refuse(.wrongRoleForClass) }
            // A selection control shows a price.
            guard Self.hasPrice(text.content) else { return .refuse(.notIdentified) }
            if context.isLive {
                // And is a toggle that is not pressed yet.
                guard control.checked == "0" else { return .refuse(.notIdentified) }
            }
        case .removeSelection:
            guard !control.isTextEntry, control.role != "AXLink" else { return .refuse(.wrongRoleForClass) }
            if context.isLive {
                let words = Set(PhraseMatcher.words(text.content))
                let isPressedToggle = control.checked == "1"
                let says = removeWords.contains(where: words.contains)
                guard isPressedToggle || says else { return .refuse(.notIdentified) }
            }
        case .toggleSection:
            guard !control.isTextEntry, !["AXLink", "AXCheckBox", "AXRadioButton"].contains(control.role) else {
                return .refuse(.wrongRoleForClass)
            }
            if context.isLive {
                // A section toggle says whether it is open.
                guard control.expanded != nil else { return .refuse(.notIdentified) }
            }
        case .switchTab:
            guard !control.isTextEntry, control.role != "AXLink" else { return .refuse(.wrongRoleForClass) }
            if context.isLive {
                // A tab says whether it is the selected one.
                guard control.selected != nil || control.checked != nil else { return .refuse(.notIdentified) }
            }
        case .enterStake:
            guard Self.stakeRoles.contains(control.role), control.subrole != "AXSearchField" else {
                return .refuse(.wrongRoleForClass)
            }
            // The field's own short name says it takes a stake.
            let name = control.name.isEmpty ? (control.placeholder ?? "") : control.name
            guard PhraseMatcher.words(name).count <= 6,
                  PhraseMatcher.contains(name, anyOf: stakePhrases),
                  !PhraseMatcher.contains(text.content, anyOf: ["search"])
            else { return .refuse(.notAStakeField) }
        case .dismissOverlay:
            guard !control.isTextEntry else { return .refuse(.wrongRoleForClass) }
            let candidate = closeCandidate(control)
            guard candidate.qualifies else { return .refuse(.notACloseControl) }
            if case .overlay(let facts) = context.condition {
                // It must be that overlay's one close control.
                guard context.path.starts(with: facts.containerPath) else { return .refuse(.notInOverlay) }
                guard facts.closeControlPath == context.path else { return .refuse(.notTheCloseControl) }
            } else if context.isLive {
                // On a live subject a close control only exists inside an
                // overlay the classifier can see.
                return .refuse(.notInOverlay)
            } else if candidate.textless {
                // A local fixture may hold an overlay that is not exposed as
                // a dialog: that is one of the barriers under test. A control
                // with no text is its close control only when its own id or
                // class says so.
                let markup = Set(PhraseMatcher.words(text.markup))
                guard markup.contains("close") || markup.contains("dismiss") else {
                    return .refuse(.notInOverlay)
                }
            }
        }
        return .allow
    }

    /// Fixture-mode convenience: one control, no page context.
    public func decide(actionClass: LiveActionClass?, control: AXNode, session: LiveSession) -> PolicyDecision {
        decide(
            actionClass: actionClass,
            context: ActionContext(control: control, path: [], condition: .clear, isLive: false, subject: nil),
            session: session)
    }
}
