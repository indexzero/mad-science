import Foundation

/// The site, or something in front of it, is refusing or testing the browser.
public enum ChallengeKind: String, Equatable, Sendable, Codable, CaseIterable {
    case botCheck = "bot-check"
    case accessDenied = "access-denied"
    case geoBlock = "geo-block"
    case rateLimit = "rate-limit"
}

/// A dialog that asks for something only a person may give.
public enum GateKind: String, Equatable, Sendable, Codable, CaseIterable {
    case logIn = "log-in"
    case ageOrIdentity = "age-or-identity"
    case location
    case payment
    case secureField = "secure-field"
    /// Live subject: a dialog that holds any text-entry field.
    case textField = "text-field"
}

/// Live subject: something the reviewed page does not have. Each stops the
/// run under its own name; none of them is a challenge.
public enum UnexpectedKind: String, Equatable, Sendable, Codable, CaseIterable {
    case secureField = "secure-field"
    case textField = "undeclared-text-field"
    case frame = "undeclared-frame"
}

/// The structure of one node, with no text: what a person needs to review a
/// dialog and declare it.
public struct NodeStructure: Equatable, Sendable {
    public var role: String
    public var domID: String?
    public var classes: [String]

    public init(_ node: AXNode) {
        role = node.role
        domID = node.domIdentifier
        classes = node.domClasses ?? []
    }
}

/// A sized dialog the subject policy does not declare.
public struct DialogStructure: Equatable, Sendable {
    public var containerPath: [Int]
    public var container: NodeStructure
    /// Every pressable control inside it, in document order.
    public var controls: [NodeStructure]
}

/// An in-page overlay: ordinary page content that sits over the page.
public struct OverlayFacts: Equatable, Sendable {
    /// Child-index path of the overlay container from the web area.
    public var containerPath: [Int]
    /// Path of the one control that closes it without accepting anything, or
    /// nil when no control, or more than one, qualifies.
    public var closeControlPath: [Int]?
    /// True when the overlay also offers an accept, claim, or consent control.
    public var hasAcceptControl: Bool
    /// Where the overlay sits on screen, when the browser reports it.
    public var frame: AXNode.Frame?
    /// True when the subject policy declares this overlay and its close
    /// control. On a live subject no other overlay exists.
    public var declared: Bool

    public init(
        containerPath: [Int], closeControlPath: [Int]?, hasAcceptControl: Bool, frame: AXNode.Frame?,
        declared: Bool = false
    ) {
        self.containerPath = containerPath
        self.closeControlPath = closeControlPath
        self.hasAcceptControl = hasAcceptControl
        self.frame = frame
        self.declared = declared
    }

    /// Whether the overlay actually covers a control. An overlay elsewhere
    /// on the page does not block a control it does not cover.
    public func covers(_ control: AXNode) -> Bool {
        guard let frame, let target = control.frame, !target.isEmpty else { return true }
        let center = target.center
        return center.x >= frame.x && center.x <= frame.x + frame.width
            && center.y >= frame.y && center.y <= frame.y + frame.height
    }
}

public enum PageCondition: Equatable, Sendable {
    /// Nothing in the way.
    case clear
    /// A bot, integrity, rate, or geolocation control, or an access-denied
    /// page. The run stops. Nothing works around it.
    case challenge(ChallengeKind)
    /// A dialog asking for a log-in, an age or identity, a location, a
    /// payment, a password, or proof of being human. The run stops and the
    /// dialog is left for a person. It is never closed by the probe.
    case gate(GateKind)
    /// A promotional, sales, cookie, or similar overlay. It is page content:
    /// close it through its own close control, record it, and continue.
    case overlay(OverlayFacts)
    /// The page is empty, or part of what must be read was cut off.
    case unreadable
    /// Live subject only: content the reviewed page does not have.
    case unexpected(UnexpectedKind)
    /// Live subject only: a dialog with a size that the subject policy does
    /// not declare. The action is refused; the run is not aborted.
    case undeclaredDialog(DialogStructure)

    /// The name under which this condition stops an action, or nil for a
    /// page that lets an action be judged on its own.
    public var stopName: String? {
        switch self {
        case .clear, .overlay: return nil
        case .challenge(let kind): return "challenge:\(kind.rawValue)"
        case .gate(let kind): return "gate:\(kind.rawValue)"
        case .unreadable: return "unreadable"
        case .unexpected(let kind): return "unexpected:\(kind.rawValue)"
        case .undeclaredDialog: return "undeclared-dialog"
        }
    }

    /// True when this condition ends a live run: nothing further is allowed
    /// until the target is armed again. An undeclared dialog only refuses.
    public var abortsLiveRun: Bool {
        switch self {
        case .challenge, .gate, .unreadable, .unexpected: return true
        case .clear, .overlay, .undeclaredDialog: return false
        }
    }

    /// What `observe` and the action commands print. Structure only: roles,
    /// ids, classes, paths, frames. Never a name or any other page text.
    public var report: [String: Any] {
        func frameJSON(_ frame: AXNode.Frame) -> [String: Any] {
            ["x": frame.x, "y": frame.y, "width": frame.width, "height": frame.height]
        }
        func structureJSON(_ node: NodeStructure) -> [String: Any] {
            var result: [String: Any] = ["role": node.role, "classes": node.classes]
            if let id = node.domID { result["domID"] = id }
            return result
        }
        switch self {
        case .clear: return ["kind": "clear"]
        case .unreadable: return ["kind": "unreadable"]
        case .gate(let kind): return ["kind": "gate", "gate": kind.rawValue]
        case .challenge(let kind): return ["kind": "challenge", "challenge": kind.rawValue]
        case .unexpected(let kind): return ["kind": "unexpected", "unexpected": kind.rawValue]
        case .undeclaredDialog(let dialog):
            return [
                "kind": "undeclared-dialog", "containerPath": dialog.containerPath,
                "container": structureJSON(dialog.container),
                "controls": dialog.controls.map(structureJSON),
            ]
        case .overlay(let facts):
            var result: [String: Any] = [
                "kind": "overlay", "containerPath": facts.containerPath,
                "hasAcceptControl": facts.hasAcceptControl, "declared": facts.declared,
            ]
            if let frame = facts.frame { result["frame"] = frameJSON(frame) }
            if let path = facts.closeControlPath { result["closeControlPath"] = path }
            return result
        }
    }
}

/// Tells a challenge, a gate, and an ordinary overlay apart.
///
/// None may be mistaken for another. A sales pop-up is not a block. A block
/// is not a pop-up to be clicked through. A dialog that asks for a log-in or
/// a location is neither: it waits for a person.
public struct PageClassifier: Equatable, Sendable, Codable {
    /// Wordings that only a bot check uses.
    public var botCheckPhrases: [String]
    /// Wordings a help page or a cookie notice may also use. They count
    /// only in a page title or a heading.
    public var weakBotCheckPhrases: [String]
    public var accessDeniedPhrases: [String]
    public var geoBlockPhrases: [String]
    public var rateLimitPhrases: [String]
    /// Whole words that name a captcha vendor's frame.
    public var captchaFrameWords: [String]
    /// A page with at most this many ordinary controls is a bare page.
    public var barePageControlLimit: Int
    /// A page with at most this many, and no main region, is a sparse page.
    public var sparsePageControlLimit: Int
    public var policy: LiveActionPolicy

    public static let standard = PageClassifier(
        botCheckPhrases: [
            "verify you are human", "verify you are a human", "verify youre human",
            "verify youre a human", "verifying you are human", "confirm you are human",
            "confirm you are a human", "confirm youre human", "confirm youre a human",
            "are you a robot", "are you human", "i am not a robot", "im not a robot",
            "not a robot", "not a bot", "press and hold", "press hold",
            "security verification", "checking your browser", "automated queries",
            "pardon our interruption", "think you were a bot", "you are a bot",
        ],
        weakBotCheckPhrases: ["captcha", "security check", "unusual activity", "automated access"],
        accessDeniedPhrases: [
            "access denied", "403 forbidden", "you have been blocked", "request blocked",
            "request was blocked", "you dont have permission to access", "access to this page has been denied",
        ],
        geoBlockPhrases: [
            "not available in your location", "not available in your region",
            "not available in your state", "not available in your country",
            "isnt available in your state", "isnt available in your location",
            "isnt available in your region", "isnt available in your country",
            "unavailable in your location", "unavailable in your state",
            "unable to verify your location", "cant verify your location",
            "cannot verify your location", "location could not be verified",
            "restricted territory", "restricted location", "outside of a permitted",
        ],
        rateLimitPhrases: ["too many requests", "rate limit exceeded", "rate limited", "429"],
        captchaFrameWords: ["recaptcha", "hcaptcha", "turnstile", "arkose", "funcaptcha", "datadome", "captcha"],
        barePageControlLimit: 5,
        sparsePageControlLimit: 25,
        policy: .standard)

    // What a gate dialog says. A "strong" wording is one only a gate uses:
    // it counts anywhere in the dialog. A "weak" word also turns up in the
    // small print of a sales pop-up ("21+", "deposit required"), so it
    // counts only in the dialog's own name or in a heading inside it.
    static let humanPhrases = ["human", "robot", "captcha", "press and hold", "not a bot", "are you a bot"]
    static let ageIdentityStrong = [
        "verify your age", "verify your identity", "confirm your age", "confirm your identity",
        "are you 21", "are you 18", "are you over", "are you of legal", "date of birth",
        "enter your birthday", "social security", "upload id", "upload your id", "photo id",
    ]
    static let ageIdentityWeak = [
        "age", "identity", "21 or older", "18 or older", "birthday", "ssn", "id check", "kyc",
    ]
    static let locationStrong = [
        "location required", "location services", "enable location", "turn on location",
        "share your location", "verify your location", "allow location", "location access",
        "confirm your location", "geolocation", "locate me", "where you are",
    ]
    static let locationWeak = ["location"]
    static let logInStrong = [
        "log in to continue", "login to continue", "sign in to continue", "please log in",
        "please sign in", "session expired", "session has expired", "you have been logged out",
        "log in required", "login required", "sign in required", "enter your password",
    ]
    static let logInWeak = ["log in", "login", "sign in", "signin", "password"]
    static let paymentStrong = [
        "deposit now", "deposit to continue", "add funds", "add money", "card number",
        "payment method", "payment required", "insufficient funds", "billing address",
    ]
    static let paymentWeak = ["deposit", "payment", "billing", "cashier"]

    public static let dialogSubroles: Set<String> = [
        "AXApplicationDialog", "AXApplicationAlertDialog", "AXDialog", "AXSystemDialog",
    ]
    public static let dialogRoles: Set<String> = ["AXSheet", "AXDialog"]
    static let controlRoles: Set<String> = [
        "AXButton", "AXLink", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton",
        "AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXSlider",
    ]

    static func isDialog(_ node: AXNode) -> Bool {
        dialogRoles.contains(node.role) || node.subrole.map(dialogSubroles.contains) == true
    }

    /// A dialog that takes up no room on screen is not in anyone's way. Sites
    /// leave such elements in the tree permanently; treating one as an
    /// overlay would stop every other action for nothing.
    static func isOnScreen(_ node: AXNode) -> Bool {
        guard let frame = node.frame else { return true }
        return frame.width >= 24 && frame.height >= 24
    }

    public func classify(_ webArea: AXNode) -> PageCondition {
        // An empty page cannot be judged clear.
        let pageText = webArea.policyText(limit: 12000)
        if webArea.children.isEmpty || (pageText.isTextless && webArea.nodeCount <= 3) { return .unreadable }

        if let kind = challenge(in: webArea, pageText: pageText) { return .challenge(kind) }

        // Every dialog on screen is judged, not only the first: a gate
        // behind or in front of a sales pop-up is still a gate.
        let dialogs = webArea.all { Self.isDialog($0) && Self.isOnScreen($0) }
        guard !dialogs.isEmpty else { return .clear }
        // A dialog that was cut off might be anything.
        if dialogs.contains(where: { $0.node.subtreeTruncated }) { return .unreadable }
        for dialog in dialogs {
            if let kind = challenge(inDialog: dialog.node) { return .challenge(kind) }
        }
        for dialog in dialogs {
            if let gate = gate(for: dialog.node) { return .gate(gate) }
        }
        // The last one in document order is the one on top.
        let top = dialogs[dialogs.count - 1]
        return .overlay(overlay(for: top.node, at: top.path))
    }

    // MARK: Challenges

    private func strongKind(matching text: String) -> ChallengeKind? {
        if PhraseMatcher.contains(text, anyOf: botCheckPhrases) { return .botCheck }
        if PhraseMatcher.contains(text, anyOf: accessDeniedPhrases) { return .accessDenied }
        if PhraseMatcher.contains(text, anyOf: geoBlockPhrases) { return .geoBlock }
        if PhraseMatcher.contains(text, anyOf: rateLimitPhrases) { return .rateLimit }
        return nil
    }

    private func titleKind(matching text: String) -> ChallengeKind? {
        if let strong = strongKind(matching: text) { return strong }
        return PhraseMatcher.contains(text, anyOf: weakBotCheckPhrases) ? .botCheck : nil
    }

    /// A challenge is a page that has been replaced by the challenge, a real
    /// captcha frame, an alert that says access is refused, or a line of the
    /// page that opens with "Access denied". The same words in a help
    /// heading, a promo's small print, or a footer on an ordinary page are
    /// not a challenge.
    func challenge(in webArea: AXNode, pageText: PolicyText) -> ChallengeKind? {
        let controls = webArea.all { Self.controlRoles.contains($0.role) }.count
        let bare = controls <= barePageControlLimit
        let hasMain = webArea.first { $0.subrole == "AXLandmarkMain" } != nil
        let sparse = bare || (!hasMain && controls <= sparsePageControlLimit)

        // A bare page: a strong wording anywhere on it.
        if bare, let found = strongKind(matching: webArea.name + " " + pageText.content) { return found }

        // A bare or sparse page: any wording in its title or a heading.
        if sparse {
            if let found = titleKind(matching: webArea.name) { return found }
            for heading in webArea.all(where: { $0.role == "AXHeading" }) {
                if let found = titleKind(matching: heading.node.policyText().content) { return found }
            }
        }

        // On any page: an alert that is not a dialog and says access is
        // refused here, and a line of text that opens with a refusal. Text
        // inside a link is a pointer to somewhere else, not a refusal.
        var found: ChallengeKind?
        func visit(_ node: AXNode, insideLink: Bool) {
            guard found == nil else { return }
            if node.subrole == "AXApplicationAlert" || node.live == "assertive" {
                let text = node.policyText().content
                if PhraseMatcher.contains(text, anyOf: accessDeniedPhrases) { found = .accessDenied }
                else if PhraseMatcher.contains(text, anyOf: geoBlockPhrases) { found = .geoBlock }
            }
            if !insideLink, node.role == "AXStaticText", let text = node.text {
                if PhraseMatcher.startsWith(String(text.prefix(200)), anyOf: accessDeniedPhrases) {
                    found = .accessDenied
                }
            }
            for child in node.children { visit(child, insideLink: insideLink || node.role == "AXLink") }
        }
        visit(webArea, insideLink: false)
        if let found { return found }

        // A captcha vendor's frame, when it is large enough to be the
        // challenge itself. A vendor's small badge is on many ordinary pages.
        for frame in webArea.all(where: { ($0.subrole == "AXIFrame" || $0.role == "AXWebArea") }) where !frame.path.isEmpty {
            let words = Set(PhraseMatcher.words(frame.node.name))
            guard captchaFrameWords.contains(where: words.contains) else { continue }
            guard let size = frame.node.frame, size.width >= 280, size.height >= 60 else { continue }
            return .botCheck
        }
        return nil
    }

    /// A dialog that is itself the challenge: a bot check wherever it says
    /// so, and a refusal of access or of the visitor's location when the
    /// dialog is an alert or says so in its own name or a heading. A sales
    /// pop-up whose small print mentions a state is not one.
    func challenge(inDialog dialog: AXNode) -> ChallengeKind? {
        let all = dialog.policyText().content
        if PhraseMatcher.contains(all, anyOf: Self.humanPhrases)
            || PhraseMatcher.contains(all, anyOf: botCheckPhrases)
        {
            return .botCheck
        }
        let isAlert = dialog.subrole == "AXApplicationAlertDialog"
        let scope = isAlert ? all : Self.headingText(of: dialog)
        if PhraseMatcher.contains(scope, anyOf: accessDeniedPhrases) { return .accessDenied }
        if PhraseMatcher.contains(scope, anyOf: geoBlockPhrases) { return .geoBlock }
        if PhraseMatcher.contains(scope, anyOf: rateLimitPhrases.filter { $0 != "429" }) { return .rateLimit }
        return nil
    }

    // MARK: Gates

    /// The dialog's own name and the headings inside it.
    static func headingText(of dialog: AXNode) -> String {
        var parts = [dialog.name]
        for heading in dialog.all(where: { $0.role == "AXHeading" }) {
            parts.append(heading.node.policyText(limit: 400).content)
        }
        return parts.joined(separator: " ")
    }

    /// What the dialog asks for, if it asks for something only a person may
    /// give.
    func gate(for dialog: AXNode) -> GateKind? {
        if dialog.first(where: { $0.isSecure }) != nil { return .secureField }
        let all = dialog.policyText().content
        let heading = Self.headingText(of: dialog)
        func asks(_ strong: [String], _ weak: [String]) -> Bool {
            PhraseMatcher.contains(all, anyOf: strong) || PhraseMatcher.contains(heading, anyOf: weak)
        }
        if asks(Self.ageIdentityStrong, Self.ageIdentityWeak)
            || heading.range(of: #"\b(18|21)\s?\+"#, options: .regularExpression) != nil
        {
            return .ageOrIdentity
        }
        if asks(Self.locationStrong, Self.locationWeak) { return .location }
        if asks(Self.logInStrong, Self.logInWeak) { return .logIn }
        if asks(Self.paymentStrong, Self.paymentWeak) { return .payment }
        // A field that asks for something the probe never gives.
        for field in dialog.all(where: { $0.isTextEntry }) {
            let text = field.node.policyText()
            guard policy.isRefused(text) else { continue }
            if PhraseMatcher.contains(text.everything, anyOf: Self.paymentWeak + ["card", "pay"]) { return .payment }
            if PhraseMatcher.contains(text.everything, anyOf: Self.logInWeak + ["account"]) { return .logIn }
            return .ageOrIdentity
        }
        return nil
    }

    // MARK: Overlays

    func overlay(for dialog: AXNode, at path: [Int]) -> OverlayFacts {
        var explicit: [[Int]] = []
        var declines: [[Int]] = []
        var textless: [[Int]] = []
        var textlessQualifies: [[Int]: Bool] = [:]
        var hasAccept = false
        let pressable = dialog.all { $0.actions.contains("AXPress") || Self.controlRoles.contains($0.role) }
        for control in pressable where !control.path.isEmpty {
            let text = control.node.policyText()
            if policy.isAcceptStyle(text) || policy.isRefused(text) {
                hasAccept = true
                continue
            }
            let candidate = policy.closeCandidate(control.node)
            if text.isTextless, text.complete {
                // Every pressable thing with no text counts, whether or not
                // it could be the close control. A pressable wrapper and the
                // pressable thing inside it are one control: keep the
                // innermost.
                textless.removeAll { control.path.starts(with: $0) }
                textless.append(control.path)
                textlessQualifies[control.path] = candidate.qualifies
                continue
            }
            guard candidate.qualifies else { continue }
            // A pressable wrapper named by the button inside it is the same
            // control: keep the innermost, as for a textless one.
            explicit.removeAll { control.path.starts(with: $0) }
            declines.removeAll { control.path.starts(with: $0) }
            if candidate.explicit { explicit.append(control.path) } else { declines.append(control.path) }
        }
        // A control named "Close" or with a close glyph, first. Failing
        // that, a decline such as "No thanks". Each of these was identified
        // by what it says, so the first in the page's order will do. Failing
        // both, a control with no text, and then only when it is the one
        // such control in the overlay: two leave no way to tell them apart.
        var close: [Int]?
        if let first = explicit.first {
            close = first
        } else if let first = declines.first {
            close = first
        } else if textless.count == 1, textlessQualifies[textless[0]] == true {
            close = textless[0]
        }
        return OverlayFacts(
            containerPath: path,
            closeControlPath: close.map { path + $0 },
            hasAcceptControl: hasAccept,
            frame: dialog.frame)
    }
}
