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
    /// A key was asked for on a text field, or under `enter-stake`, on a
    /// live subject.
    case keyOnTextField = "key-on-text-field"
    /// On a live subject a control inside a link goes where the link goes.
    case insideLink = "inside-link"
    /// On a live subject a control inside a container whose own name or
    /// markup marks a refused control belongs to that control.
    case insideRefusedControl = "inside-refused-control"
    /// `type` never adds to what a field already holds.
    case fieldNotEmpty = "field-not-empty"
    /// On a live subject a stake field sits inside a declared container.
    case notInStakeContainer = "not-in-stake-container"
    /// The per-day cap on live actions for this origin is spent.
    case dailyCapReached = "daily-cap-reached"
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
    /// Actions already taken today on this origin.
    public var dailyActionsTaken: Int

    public init(
        signedOut: SignedOutState,
        fixtureParityPassed: Bool,
        targetValid: Bool,
        actionsTaken: Int,
        secondsSinceLastAction: Double?,
        dailyActionsTaken: Int = 0
    ) {
        self.signedOut = signedOut
        self.fixtureParityPassed = fixtureParityPassed
        self.targetValid = targetValid
        self.actionsTaken = actionsTaken
        self.secondsSinceLastAction = secondsSinceLastAction
        self.dailyActionsTaken = dailyActionsTaken
    }
}

/// Matches whole words and whole-word phrases in accessible text.
public enum PhraseMatcher {
    /// Glyphs that mean "close" on their own.
    public static let closeGlyphs: Set<String> = ["×", "✕", "✖", "✗", "✘", "❌", "⨯", "╳", "x", "X"]
    /// Letters that mean "close" only on a control the size of an icon: "X"
    /// is also the draw in a 1X2 market.
    public static let letterCloseGlyphs: Set<String> = ["x", "X"]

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
            // "Close dialog close": the lead word may recur in the tail.
            return all.dropFirst(lead.count).allSatisfy { tail.contains($0) || lead.contains($0) }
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
                guard seen.insert(trimmed.lowercased()).inserted else { continue }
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

/// DOM ids and classes, matched exactly. Never a prefix, a pattern, or a
/// wildcard.
public struct Markup: Equatable, Sendable, Codable {
    public var ids: [String]
    public var classes: [String]

    public init(ids: [String] = [], classes: [String] = []) {
        self.ids = ids
        self.classes = classes
    }

    enum CodingKeys: String, CodingKey { case ids, classes }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        ids = try values.decodeIfPresent([String].self, forKey: .ids) ?? []
        classes = try values.decodeIfPresent([String].self, forKey: .classes) ?? []
        for value in ids + classes where !SubjectPolicy.isIdentifier(value) {
            throw DecodingError.dataCorruptedError(
                forKey: .ids, in: values, debugDescription: "\(value) is not one exact id or class")
        }
    }

    public var isEmpty: Bool { ids.isEmpty && classes.isEmpty }

    public func matches(_ node: AXNode) -> Bool {
        if let id = node.domIdentifier, ids.contains(id) { return true }
        return (node.domClasses ?? []).contains { classes.contains($0) }
    }
}

/// An overlay the subject is known to show, and the one control that closes
/// it. Both written from observation and reviewed.
public struct OverlayDeclaration: Equatable, Sendable, Codable {
    public var container: Markup
    public var close: Markup

    public init(container: Markup, close: Markup) {
        self.container = container
        self.close = close
    }

    enum CodingKeys: String, CodingKey { case container, close }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        container = try values.decode(Markup.self, forKey: .container)
        close = try values.decode(Markup.self, forKey: .close)
        guard !container.isEmpty, !close.isEmpty else {
            throw DecodingError.dataCorruptedError(
                forKey: .container, in: values, debugDescription: "an overlay names its container and its close control")
        }
    }
}

/// What a live subject declares about itself, written from observation and
/// reviewed. Without one, nothing may be done on a live origin.
public struct SubjectPolicy: Equatable, Sendable, Codable {
    public static let version = 2

    public var version: Int
    /// The one exact origin this policy speaks for.
    public var origin: String
    /// The DOM id of the one control a signed-out page shows, and only a
    /// signed-out page.
    public var signedOutMarker: String
    /// The landmark that control sits in, and whose controls are declared.
    public var signedOutLandmark: String
    /// The DOM ids of every control seen in that landmark signed out.
    public var bannerControlIDs: [String]
    /// How many controls with no DOM id that landmark may hold, by role.
    public var bannerControlsWithoutID: [String: Int]
    /// Further phrases that mean signed in on this site, in any node.
    public var signedInPhrases: [String]
    /// For each action class, the DOM classes of the controls it may act on.
    public var classes: [String: [String]]
    /// Overlays that may be closed, each with its close control.
    public var overlays: [OverlayDeclaration]
    /// Classes of the text-entry fields the page may hold.
    public var textFields: [String]
    /// Frames the page may hold.
    public var frames: Markup
    /// Where a stake field may sit.
    public var stakeContainers: Markup
    /// The exact pathnames on which input is allowed.
    public var paths: [String]

    public init(
        origin: String,
        signedOutMarker: String,
        signedOutLandmark: String = "AXLandmarkBanner",
        bannerControlIDs: [String] = [],
        bannerControlsWithoutID: [String: Int] = [:],
        signedInPhrases: [String] = [],
        classes: [String: [String]],
        overlays: [OverlayDeclaration] = [],
        textFields: [String] = [],
        frames: Markup = Markup(),
        stakeContainers: Markup = Markup(),
        paths: [String]
    ) {
        version = Self.version
        self.origin = origin
        self.signedOutMarker = signedOutMarker
        self.signedOutLandmark = signedOutLandmark
        self.bannerControlIDs = bannerControlIDs
        self.bannerControlsWithoutID = bannerControlsWithoutID
        self.signedInPhrases = signedInPhrases
        self.classes = classes
        self.overlays = overlays
        self.textFields = textFields
        self.frames = frames
        self.stakeContainers = stakeContainers
        self.paths = paths
    }

    enum CodingKeys: String, CodingKey {
        case version, origin, signedOutMarker, signedOutLandmark, bannerControlIDs, bannerControlsWithoutID
        case signedInPhrases, classes, overlays, textFields, frames, stakeContainers, paths
    }

    /// One exact DOM id or class: not empty, no space, no wildcard, no
    /// pattern character.
    static func isIdentifier(_ value: String) -> Bool {
        !value.isEmpty && value.rangeOfCharacter(from: .whitespacesAndNewlines) == nil
            && !value.contains("*") && !value.contains("?") && value != "."
    }

    /// Every field must be written out, and every value must be exact. A
    /// file that names an action class the probe does not have, an empty
    /// string, or a wildcard is not a policy.
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        func fail(_ key: CodingKeys, _ why: String) -> Error {
            DecodingError.dataCorruptedError(forKey: key, in: values, debugDescription: why)
        }
        version = try values.decode(Int.self, forKey: .version)
        guard version == Self.version else { throw fail(.version, "unknown subject policy version") }
        origin = try values.decode(String.self, forKey: .origin)
        signedOutMarker = try values.decode(String.self, forKey: .signedOutMarker)
        signedOutLandmark = try values.decode(String.self, forKey: .signedOutLandmark)
        bannerControlIDs = try values.decode([String].self, forKey: .bannerControlIDs)
        bannerControlsWithoutID = try values.decode([String: Int].self, forKey: .bannerControlsWithoutID)
        signedInPhrases = try values.decode([String].self, forKey: .signedInPhrases)
        classes = try values.decode([String: [String]].self, forKey: .classes)
        overlays = try values.decode([OverlayDeclaration].self, forKey: .overlays)
        textFields = try values.decode([String].self, forKey: .textFields)
        frames = try values.decode(Markup.self, forKey: .frames)
        stakeContainers = try values.decode(Markup.self, forKey: .stakeContainers)
        paths = try values.decode([String].self, forKey: .paths)

        guard Origin.of(origin) == origin else { throw fail(.origin, "the origin is not an exact origin") }
        guard Self.isIdentifier(signedOutMarker) else { throw fail(.signedOutMarker, "the marker is one exact DOM id") }
        guard signedOutLandmark.hasPrefix("AXLandmark"), Self.isIdentifier(signedOutLandmark) else {
            throw fail(.signedOutLandmark, "the landmark is an AXLandmark subrole")
        }
        guard bannerControlIDs.allSatisfy(Self.isIdentifier),
              bannerControlsWithoutID.allSatisfy({ $0.key.hasPrefix("AX") && Self.isIdentifier($0.key) && $0.value >= 0 })
        else { throw fail(.bannerControlIDs, "banner controls are exact ids and a count by role") }
        guard signedInPhrases.allSatisfy({ PhraseMatcher.words($0).count > 0 && !$0.contains("*") }) else {
            throw fail(.signedInPhrases, "a signed-in phrase has words")
        }
        for (key, list) in classes {
            guard let actionClass = LiveActionClass(rawValue: key), actionClass != .dismissOverlay else {
                throw fail(.classes, "\(key) is not a class a subject may declare")
            }
            guard !list.isEmpty, list.allSatisfy(Self.isIdentifier) else {
                throw fail(.classes, "\(key) needs one or more exact classes")
            }
        }
        guard textFields.allSatisfy(Self.isIdentifier) else { throw fail(.textFields, "exact classes only") }
        guard !paths.isEmpty, paths.allSatisfy({
            $0.hasPrefix("/") && !$0.contains("?") && !$0.contains("#") && !$0.contains("*")
                && $0.rangeOfCharacter(from: .whitespacesAndNewlines) == nil
        }) else { throw fail(.paths, "each path is one exact pathname") }
    }

    public func declares(_ actionClass: LiveActionClass, for control: AXNode) -> Bool {
        let declared = classes[actionClass.rawValue] ?? []
        return !declared.isEmpty && (control.domClasses ?? []).contains { declared.contains($0) }
    }

    /// The control carries a class declared for any action class.
    public func declaresAnyClass(_ node: AXNode) -> Bool {
        LiveActionClass.allCases.contains { declares($0, for: node) }
    }

    /// The node is a declared overlay's container or close control.
    public func declaresOverlayPart(_ node: AXNode) -> Bool {
        overlays.contains { $0.container.matches(node) || $0.close.matches(node) }
    }

    public func declaresTextField(_ node: AXNode) -> Bool {
        (node.domClasses ?? []).contains { textFields.contains($0) }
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

    /// With no subject policy the answer is never "signed out". With one,
    /// "signed out" needs all of these: exactly one node carries the marker
    /// id, it is an enabled control with a size, its nearest landmark is the
    /// declared one, and every control in that landmark is one seen there
    /// signed out. A truncated capture is never "signed out".
    public static func evaluate(_ tree: AXNode, subject: SubjectPolicy?) -> SignedOutState {
        var signedIn = false
        let extra = subject?.signedInPhrases ?? []
        let landmark = subject?.signedOutLandmark ?? "AXLandmarkBanner"
        var markers: [(node: AXNode, nearest: String?)] = []
        var unexpectedInLandmark = false
        var unnamedInLandmark: [String: Int] = [:]

        func visit(_ node: AXNode, nearest: String?, inLandmark: Bool, isRoot: Bool) {
            var here = nearest
            if let subrole = node.subrole, subrole.hasPrefix("AXLandmark") { here = subrole }
            let insideDeclared = inLandmark || (!isRoot && node.subrole == landmark)
            for candidate in [node.label, node.title, node.text] {
                guard let candidate, !candidate.isEmpty else { continue }
                if PhraseMatcher.contains(candidate, anyOf: signedInPhrases + extra) { signedIn = true }
            }
            let name = node.name
            // An amount of money anywhere in the banner is an account
            // balance, whatever kind of node holds it: the signed-out
            // banner shows none.
            if insideDeclared {
                for candidate in [node.label, node.title, node.text, node.value] {
                    guard let candidate else { continue }
                    if candidate.range(of: #"[$£€]\s?\d"#, options: .regularExpression) != nil { signedIn = true }
                }
            }
            let isControl = (node.isInteractive || node.isTextEntry) && node.role != "AXStaticText"
            if isControl, !name.isEmpty {
                if PhraseMatcher.equals(name, anyOf: signedInControlNames) { signedIn = true }
                // A control in the banner that shows money is a balance too.
                if insideDeclared, name.range(of: #"[$£€]\s?\d"#, options: .regularExpression) != nil {
                    signedIn = true
                }
            }
            if let subject, node.domIdentifier == subject.signedOutMarker { markers.append((node, here)) }
            // Every control in the declared landmark must be one seen there
            // signed out.
            if let subject, inLandmark, isControl || node.actions.contains("AXPress") {
                if let id = node.domIdentifier {
                    if id != subject.signedOutMarker, !subject.bannerControlIDs.contains(id) {
                        unexpectedInLandmark = true
                    }
                } else {
                    unnamedInLandmark[node.role, default: 0] += 1
                }
            }
            for child in node.children {
                visit(child, nearest: here, inLandmark: insideDeclared, isRoot: false)
            }
        }
        visit(tree, nearest: nil, inLandmark: false, isRoot: true)

        if signedIn { return .signedIn }
        guard let subject, !tree.subtreeTruncated else { return .ambiguous }
        guard markers.count == 1, let marker = markers.first else { return .ambiguous }
        let control = marker.node
        guard control.isInteractive, control.role != "AXStaticText", control.enabled == true,
              let frame = control.frame, !frame.isEmpty,
              marker.nearest == subject.signedOutLandmark
        else { return .ambiguous }
        guard !unexpectedInLandmark,
              unnamedInLandmark.allSatisfy({ $0.value <= subject.bannerControlsWithoutID[$0.key] ?? 0 })
        else { return .ambiguous }
        return .signedOut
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
    /// The control's ancestors, outermost first, from the web area down.
    public var ancestors: [AXNode]

    public init(
        control: AXNode, path: [Int], condition: PageCondition, isLive: Bool, subject: SubjectPolicy?,
        ancestors: [AXNode] = []
    ) {
        self.control = control
        self.path = path
        self.condition = condition
        self.isLive = isLive
        self.subject = subject
        self.ancestors = ancestors
    }

    /// The context of the node at `path` in a captured tree.
    public init(tree: AXNode, path: [Int], control: AXNode? = nil, condition: PageCondition, isLive: Bool, subject: SubjectPolicy?) {
        var chain: [AXNode] = []
        var current = tree
        for index in path {
            chain.append(current)
            guard current.children.indices.contains(index) else { break }
            current = current.children[index]
        }
        self.init(
            control: control ?? current, path: path, condition: condition, isLive: isLive, subject: subject,
            ancestors: chain)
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
    /// Patterns in a control's content that mark it too: an amount to stake
    /// or to add, and an age.
    public var refusedPatterns: [String]
    /// Words in a close control's markup that veto it: it accepts or claims.
    public var closeMarkupVeto: [String]
    public var actionBudget: Int
    /// Live actions allowed on one origin in one day, whatever is armed.
    public var dailyCap: Int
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
            // D-009 N6: a second line behind positive identification.
            "rebet", "logon", "signon", "passkey", "authenticate", "venmo", "visa", "mastercard",
            "skrill", "trustly", "bitcoin", "crypto", "selfie", "passport", "license", "licence",
            "install",
            // D-009 D2: verbs that finish or start something. Not "play" or
            // "enter": the fixture pages use both in their own text.
            "finalize", "complete", "proceed", "finish", "done", "next", "book", "start", "begin",
            "spin", "reload", "ach", "wire", "detect", "share", "go",
        ],
        refusedPhrases: [
            "log in", "log me in", "log out", "sign in", "sign up", "sign me up", "sign out",
            "sign off", "get started", "play now", "bet now", "apple pay", "add money",
            "cash out", "upload id", "21 or older", "im 21", "i am 21", "social security",
            "date of birth", "opt in", "top up", "id check", "responsible gaming", "self exclusion",
            // D-009 N6.
            "quick bet", "bet again", "repeat bet", "bet max", "max bet", "one tap bet", "strike bet",
            "make bet", "send bet", "log on", "sign on", "face id", "create profile", "new player",
            "returning player", "grab offer", "take offer", "unlock offer", "count me in", "scan id",
            "drivers license", "driver license", "last 4", "find me",
            "detect my location", "where am i", "check my state", "remember me", "promo code",
            "send code", "text me", "phone number", "zip code", "quick add",
            "send it", "im in", "while using",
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
            "cookie", "cookies", "esc", "escape", "x",
        ],
        removeWords: ["remove", "delete"],
        refusedPatterns: [
            #"(?i)\bbet\s*[$£€]?\s*\d"#, #"(?i)\badd\s*[$£€]\s*\d"#, #"(?i)\+\s*[$£€]\s*\d"#,
            #"\b(18|21)\s?\+"#, #"(?i)\bplay\s*\+"#,
            // "I'm over 21", but not a total such as "Over 21.5".
            #"(?i)\bover\s+(18|21)\b(?![.,]\d)"#,
        ],
        closeMarkupVeto: ["claim", "redeem", "activate", "enroll", "subscribe", "accept", "agree", "optin"],
        actionBudget: 12,
        dailyCap: 60,
        minimumSecondsBetweenActions: 1.5,
        stakeAmount: "1",
        iconSizeLimit: 64)

    static let pressRoles: Set<String> = ["AXButton", "AXGroup", "AXImage", "AXCell", "AXStaticText"]
    static let closeRoles: Set<String> = ["AXButton", "AXGroup", "AXImage"]
    static let stakeRoles: Set<String> = ["AXTextField", "AXComboBox"]
    static let sectionRoles: Set<String> = ["AXButton", "AXDisclosureTriangle"]
    static let tabRoles: Set<String> = ["AXRadioButton", "AXTab"]
    /// A field whose name holds one of these is not a stake field anywhere.
    static let notStakeWords: Set<String> = ["limit", "limits", "max", "maximum", "daily", "search", "find", "filter"]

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
        // "Bet $10 to win $21", "Add $50", "+$50", "21+": an amount or an age.
        for pattern in refusedPatterns where text.content.range(of: pattern, options: .regularExpression) != nil {
            return true
        }
        return false
    }

    /// Whether a declared overlay's declared close control may be pressed.
    /// It needs no close wording: the policy names it. It must be a button,
    /// or a pressable group or image, enabled, going nowhere, read in full,
    /// with no accept or claim wording in its content or markup and no
    /// refused wording in its content. Its markup is not read for refused
    /// words: "deposit-match-modal__close" closes a deposit promotion.
    public func declaredCloseQualifies(_ control: AXNode) -> Bool {
        let text = control.policyText()
        guard text.complete, !control.isSecure, !control.isTextEntry else { return false }
        guard !PhraseMatcher.hasMixedScriptWord(text.everything) else { return false }
        guard Self.closeRoles.contains(control.role), control.url == nil else { return false }
        guard control.actions.contains("AXPress"), control.enabled != false else { return false }
        return !closeVetoed(text)
    }

    /// Refused words read from the content and role descriptions only;
    /// accept and claim words from everything, markup included.
    func closeVetoed(_ text: PolicyText) -> Bool {
        var spoken = text
        spoken.markup = ""
        if isRefused(spoken) || isAcceptStyle(text) { return true }
        let markup = Set(PhraseMatcher.words(text.markup))
        return closeMarkupVeto.contains(where: markup.contains)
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
        // A symbol is text. Only the listed close glyphs mean "close", and a
        // letter only on a control the size of an icon.
        let glyph = text.content.trimmingCharacters(in: .whitespacesAndNewlines)
        if PhraseMatcher.letterCloseGlyphs.contains(glyph) {
            guard let frame = control.frame, !frame.isEmpty,
                  frame.width <= iconSizeLimit, frame.height <= iconSizeLimit
            else { return .no }
            return CloseCandidate(qualifies: true, textless: false, explicit: true)
        }
        if PhraseMatcher.closeGlyphs.contains(glyph) {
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
        guard session.dailyActionsTaken < dailyCap else { return .refuse(.dailyCapReached) }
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
        let liveClose = context.isLive && actionClass == .dismissOverlay
        if liveClose {
            // A declared close control: refused words from what it says,
            // accept and claim words from everything, markup included.
            var spoken = text
            spoken.markup = ""
            if isRefused(spoken) { return .refuse(.refusedControl) }
            if closeVetoed(text) { return .refuse(.acceptStyleControl) }
        } else {
            let stakeField = actionClass == .enterStake && Self.stakeRoles.contains(control.role)
            if isRefused(text, asStakeField: stakeField) { return .refuse(.refusedControl) }
            if isAcceptStyle(text) { return .refuse(.acceptStyleControl) }
        }

        if context.isLive {
            // On a live subject a control inside a link goes where the link
            // goes, whatever the control is.
            if context.ancestors.contains(where: { $0.role == "AXLink" }) { return .refuse(.insideLink) }
            // Nor may it sit inside something whose own name or markup is a
            // refused control's ("Log in to place bet", "place-bet-button").
            // A declared overlay's close control is the exception: the
            // overlay's own headline is not read (D-009 M13).
            for ancestor in context.ancestors.dropFirst() where actionClass != .dismissOverlay {
                var markup = ancestor.domIdentifier.map(PhraseMatcher.markupWords) ?? ""
                for name in ancestor.domClasses ?? [] { markup += " " + PhraseMatcher.markupWords(name) }
                let own = PolicyText(
                    content: [ancestor.label, ancestor.title, ancestor.help].compactMap { $0 }.joined(separator: " "),
                    roles: "", markup: markup, complete: true, isTextless: false)
                if isRefused(own) { return .refuse(.insideRefusedControl) }
            }
            // And the control's own markup must be one the subject's
            // reviewed policy declares for this class.
            if actionClass != .dismissOverlay, context.subject?.declares(actionClass, for: control) != true {
                return .refuse(.classNotDeclared)
            }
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
                // Both browsers report an expanded state on every node, so
                // the role is what identifies a section toggle.
                guard Self.sectionRoles.contains(control.role) else { return .refuse(.wrongRoleForClass) }
                guard control.expanded != nil else { return .refuse(.notIdentified) }
            }
        case .switchTab:
            guard !control.isTextEntry, control.role != "AXLink" else { return .refuse(.wrongRoleForClass) }
            if context.isLive {
                // Likewise a selected state: a tab is a radio button or a tab.
                guard Self.tabRoles.contains(control.role) else { return .refuse(.wrongRoleForClass) }
                guard control.selected != nil || control.checked != nil else { return .refuse(.notIdentified) }
            }
        case .enterStake:
            guard Self.stakeRoles.contains(control.role), control.subrole != "AXSearchField" else {
                return .refuse(.wrongRoleForClass)
            }
            // The field's own short name says it takes a stake, and nothing
            // in it says it is a limit or a search.
            let name = control.name.isEmpty ? (control.placeholder ?? "") : control.name
            let words = Set(PhraseMatcher.words(text.content + " " + name))
            guard PhraseMatcher.words(name).count <= 6,
                  PhraseMatcher.contains(name, anyOf: stakePhrases),
                  !Self.notStakeWords.contains(where: words.contains)
            else { return .refuse(.notAStakeField) }
            if context.isLive {
                guard let containers = context.subject?.stakeContainers, !containers.isEmpty,
                      context.ancestors.contains(where: containers.matches)
                else { return .refuse(.notInStakeContainer) }
            }
        case .dismissOverlay:
            guard !control.isTextEntry else { return .refuse(.wrongRoleForClass) }
            if context.isLive {
                // On a live subject a close control exists only as the
                // declared close control of a declared overlay.
                guard case .overlay(let facts) = context.condition, facts.declared else {
                    return .refuse(.notInOverlay)
                }
                guard context.path.starts(with: facts.containerPath) else { return .refuse(.notInOverlay) }
                guard facts.closeControlPath == context.path else { return .refuse(.notTheCloseControl) }
                guard declaredCloseQualifies(control) else { return .refuse(.notACloseControl) }
                return .allow
            }
            let candidate = closeCandidate(control)
            guard candidate.qualifies else { return .refuse(.notACloseControl) }
            if case .overlay(let facts) = context.condition {
                // It must be that overlay's one close control.
                guard context.path.starts(with: facts.containerPath) else { return .refuse(.notInOverlay) }
                guard facts.closeControlPath == context.path else { return .refuse(.notTheCloseControl) }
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

    /// Decides whether a key may be sent to a control.
    ///
    /// Return in a text field submits the form around it, which on a slip
    /// can place the bet, and Space types into it. So on a live subject no
    /// key is ever sent to a text field, or under `enter-stake`: a stake is
    /// typed and left where it is. Everything else is decided as a press is.
    public func decideKey(
        actionClass: LiveActionClass?,
        context: ActionContext,
        session: LiveSession
    ) -> PolicyDecision {
        if context.isLive, actionClass == .enterStake || context.control.isTextEntry {
            return .refuse(.keyOnTextField)
        }
        return decide(actionClass: actionClass, context: context, session: session)
    }

    /// Fixture-mode convenience: one control, no page context.
    public func decide(actionClass: LiveActionClass?, control: AXNode, session: LiveSession) -> PolicyDecision {
        decide(
            actionClass: actionClass,
            context: ActionContext(control: control, path: [], condition: .clear, isLive: false, subject: nil),
            session: session)
    }
}
