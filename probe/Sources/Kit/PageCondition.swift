import Foundation

/// Why a live run must stop in a browser.
public enum ChallengeKind: String, Equatable, Sendable, Codable, CaseIterable {
    case botCheck = "bot-check"
    case accessDenied = "access-denied"
    case geoBlock = "geo-block"
}

/// An in-page overlay: ordinary page content that sits over the page.
public struct OverlayFacts: Equatable, Sendable {
    /// Child-index path of the overlay container from the web area.
    public var containerPath: [Int]
    /// Path of a control that closes it without accepting anything.
    public var closeControlPath: [Int]?
    /// True when the overlay also offers an accept, claim, or consent control.
    public var hasAcceptControl: Bool
    /// Where the overlay sits on screen, when the browser reports it.
    public var frame: AXNode.Frame?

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
    /// A bot, integrity, or geolocation control, or an access-denied page.
    /// The run stops. Nothing works around it.
    case challenge(ChallengeKind)
    /// A promotional, sales, cookie, or similar overlay. It is page content:
    /// close it through its own close control, record it, and continue.
    case overlay(OverlayFacts)
}

/// Tells a real challenge from an ordinary overlay.
///
/// The two must not be confused in either direction. A sales pop-up is not a
/// block, and a block is not a pop-up to be clicked through.
public struct PageClassifier: Equatable, Sendable, Codable {
    public var botCheckPhrases: [String]
    public var accessDeniedPhrases: [String]
    public var geoBlockPhrases: [String]
    /// A page with at most this many nodes counts as a bare interstitial.
    public var sparsePageNodeLimit: Int
    public var policy: LiveActionPolicy

    public init(
        botCheckPhrases: [String],
        accessDeniedPhrases: [String],
        geoBlockPhrases: [String],
        sparsePageNodeLimit: Int,
        policy: LiveActionPolicy
    ) {
        self.botCheckPhrases = botCheckPhrases
        self.accessDeniedPhrases = accessDeniedPhrases
        self.geoBlockPhrases = geoBlockPhrases
        self.sparsePageNodeLimit = sparsePageNodeLimit
        self.policy = policy
    }

    public static let standard = PageClassifier(
        botCheckPhrases: [
            "verify you are human", "verify you are a human", "verifying you are human",
            "are you a robot", "i am not a robot", "i m not a robot", "captcha",
            "press and hold", "press hold", "security check", "checking your browser",
            "unusual activity", "automated access", "automated queries",
        ],
        accessDeniedPhrases: [
            "access denied", "403 forbidden", "you have been blocked", "request blocked",
            "request was blocked", "you don t have permission to access",
        ],
        geoBlockPhrases: [
            "not available in your location", "not available in your region",
            "not available in your state", "not available in your country",
            "unable to verify your location", "location could not be verified",
            "restricted territory", "outside of a permitted",
        ],
        sparsePageNodeLimit: 120,
        policy: .standard)

    public static let dialogSubroles: Set<String> = [
        "AXApplicationDialog", "AXApplicationAlertDialog", "AXDialog", "AXSystemDialog",
    ]
    public static let dialogRoles: Set<String> = ["AXSheet", "AXDialog"]

    static func isDialog(_ node: AXNode) -> Bool {
        dialogRoles.contains(node.role) || node.subrole.map(dialogSubroles.contains) == true
    }

    public func classify(_ webArea: AXNode) -> PageCondition {
        if let kind = challenge(in: webArea) { return .challenge(kind) }
        if let overlay = overlay(in: webArea) { return .overlay(overlay) }
        return .clear
    }

    // MARK: Challenges

    /// A challenge phrase counts only where it dominates the page: on a bare
    /// interstitial, in the page's main heading or title, or in a dialog.
    /// The same words in a footer disclaimer on a full page do not count.
    func challenge(in webArea: AXNode) -> ChallengeKind? {
        let sparse = webArea.nodeCount <= sparsePageNodeLimit
        var prominent: [String] = [webArea.name]
        prominent += webArea.all { $0.role == "AXHeading" }.map { $0.node.descriptiveText(limit: 200) }
        prominent += webArea.all { Self.isDialog($0) && Self.isOnScreen($0) }
            .map { $0.node.descriptiveText(limit: 400) }
        let scope = sparse ? [webArea.descriptiveText(limit: 2000)] + prominent : prominent

        func matches(_ phrases: [String]) -> Bool {
            scope.contains { PhraseMatcher.contains($0, anyOf: phrases) }
        }
        if matches(botCheckPhrases) { return .botCheck }
        if matches(accessDeniedPhrases) { return .accessDenied }
        if matches(geoBlockPhrases) { return .geoBlock }
        // A challenge widget in a frame is a challenge wherever it sits.
        let frames = webArea.all { $0.role == "AXWebArea" || $0.subrole == "AXIFrame" || $0.role == "AXScrollArea" }
        for frame in frames where !frame.path.isEmpty {
            if PhraseMatcher.contains(frame.node.name, anyOf: ["captcha", "recaptcha", "hcaptcha", "challenge"]) {
                return .botCheck
            }
        }
        return nil
    }

    // MARK: Overlays

    /// A dialog that takes up no room on screen is not in anyone's way. Sites
    /// leave such elements in the tree permanently; treating one as an
    /// overlay would stop every other action for nothing.
    static func isOnScreen(_ node: AXNode) -> Bool {
        guard let frame = node.frame else { return true }
        return frame.width >= 24 && frame.height >= 24
    }

    func overlay(in webArea: AXNode) -> OverlayFacts? {
        guard let dialog = webArea.first(where: { Self.isDialog($0) && Self.isOnScreen($0) }) else { return nil }
        let controls = dialog.node.all { $0.isInteractive && !$0.isTextEntry }
        var closePath: [Int]?
        var hasAccept = false
        for control in controls {
            let text = control.node.descriptiveText(limit: 120)
            let accepts = PhraseMatcher.contains(text, anyOf: policy.acceptPhrases)
                || PhraseMatcher.equals(text, anyOf: policy.acceptExact)
            let refused = PhraseMatcher.contains(text, anyOf: policy.refusedPhrases)
            if accepts || refused {
                hasAccept = hasAccept || accepts
                continue
            }
            let closes = PhraseMatcher.contains(text, anyOf: policy.closePhrases)
                || PhraseMatcher.equals(text, anyOf: policy.closeExact)
            if closes, closePath == nil {
                closePath = dialog.path + control.path
            }
        }
        return OverlayFacts(
            containerPath: dialog.path,
            closeControlPath: closePath,
            hasAcceptControl: hasAccept,
            frame: dialog.node.frame)
    }
}
