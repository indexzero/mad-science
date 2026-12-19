import Foundation

/// The stricter reading a live subject gets. A fixture page is judged by
/// `classify`; a live page by `classifyLive`, which takes the subject's
/// reviewed policy as input and fails closed on anything that page did not
/// have when it was reviewed.
extension PageClassifier {
    /// Wordings that stop a live run wherever they appear outside a link, in
    /// addition to every list the fixture classifier uses. A bare number is
    /// never one: "429" is also a price.
    static let liveBotCheckPhrases = [
        "just a moment", "enable javascript and cookies", "please enable js", "real person",
        "unusual traffic", "detected unusual", "are you a bot", "solve this puzzle",
    ]
    static let liveAccessDeniedPhrases = [
        "forbidden", "request unsuccessful", "incident id", "requested url was rejected",
        "request has been blocked", "has been restricted", "access restricted", "been blocked",
    ]
    static let liveGeoBlockPhrases = [
        "not offered where you are", "not available in your jurisdiction", "not offered in your area",
        "isnt offered in your area", "outside a permitted", "outside a state where",
    ]
    static let liveRateLimitPhrases = [
        "too many requests", "rate limit exceeded", "rate limited", "error 429", "http 429",
        "too many attempts", "try again later", "doing that too much", "slow down",
    ]

    /// The smallest frame that is read as content rather than a badge.
    static let liveFrameSize = (width: 280.0, height: 60.0)
    /// The smallest dialog extent that is in anyone's way.
    static let dialogSize = 24.0

    /// The kind of challenge a piece of text names, reading every list.
    func liveChallengeKind(_ text: String) -> ChallengeKind? {
        if PhraseMatcher.contains(text, anyOf: botCheckPhrases + weakBotCheckPhrases + Self.humanPhrases + Self.liveBotCheckPhrases) {
            return .botCheck
        }
        if PhraseMatcher.contains(text, anyOf: accessDeniedPhrases + Self.liveAccessDeniedPhrases) { return .accessDenied }
        if PhraseMatcher.contains(text, anyOf: geoBlockPhrases + Self.liveGeoBlockPhrases) { return .geoBlock }
        if PhraseMatcher.contains(text, anyOf: rateLimitPhrases.filter { $0 != "429" } + Self.liveRateLimitPhrases) {
            return .rateLimit
        }
        return nil
    }

    /// The gate a piece of text asks for, by wordings only a gate uses.
    static func liveGateKind(_ text: String) -> GateKind? {
        if PhraseMatcher.contains(text, anyOf: ageIdentityStrong) { return .ageOrIdentity }
        if PhraseMatcher.contains(text, anyOf: locationStrong) { return .location }
        if PhraseMatcher.contains(text, anyOf: logInStrong) { return .logIn }
        if PhraseMatcher.contains(text, anyOf: paymentStrong) { return .payment }
        return nil
    }

    /// A dialog's extent: the union of its own frame and every descendant's.
    /// A fixed wrapper of no height around positioned content has the extent
    /// of that content. Nil when nothing in it reports a frame.
    public static func extent(of dialog: AXNode) -> AXNode.Frame? {
        var minX = Double.infinity, minY = Double.infinity
        var maxX = -Double.infinity, maxY = -Double.infinity
        func visit(_ node: AXNode) {
            if let frame = node.frame {
                minX = min(minX, frame.x)
                minY = min(minY, frame.y)
                maxX = max(maxX, frame.x + max(frame.width, 0))
                maxY = max(maxY, frame.y + max(frame.height, 0))
            }
            node.children.forEach(visit)
        }
        visit(dialog)
        guard minX.isFinite else { return nil }
        return AXNode.Frame(x: minX, y: minY, width: maxX - minX, height: maxY - minY)
    }

    /// True when a dialog takes up room. A dialog that reports no frame at
    /// all might be anywhere, so it counts as sized.
    public static func isSized(_ dialog: AXNode) -> Bool {
        guard let extent = extent(of: dialog) else { return true }
        return extent.width >= dialogSize && extent.height >= dialogSize
    }

    static func isFrame(_ node: AXNode, path: [Int]) -> Bool {
        node.subrole == "AXIFrame" || (node.role == "AXWebArea" && !path.isEmpty)
    }

    /// The text a node itself carries, not its descendants'.
    static func ownText(_ node: AXNode) -> String {
        [node.label, node.title, node.text, node.help, node.placeholder, node.value]
            .compactMap { $0 }.joined(separator: " ")
    }

    /// Classifies a live subject's page against its reviewed policy.
    ///
    /// In order: a page that cannot be read in full; any challenge wording
    /// outside a link; a dialog that holds a field; any other unexpected
    /// content; a sized dialog the policy does not declare; a page with
    /// neither the signed-out marker nor any declared control; a declared
    /// overlay; and only then a clear page.
    public func classifyLive(_ webArea: AXNode, subject: SubjectPolicy) -> PageCondition {
        // 1. Unreadable: empty, cut off anywhere, or holding a node that
        // could not be read at all.
        let pageText = webArea.policyText(limit: 12000)
        if webArea.children.isEmpty || (pageText.isTextless && webArea.nodeCount <= 3) { return .unreadable }
        if webArea.subtreeTruncated { return .unreadable }
        if webArea.first(where: { $0.role == "AXUnknown" }) != nil { return .unreadable }

        // 2. Challenge and gate wording in any node outside a link, the
        // page's own title included; a vendor's frame of any size.
        var challenge: ChallengeKind?
        var wordedGate: GateKind?
        func visit(_ node: AXNode, path: [Int], insideLink: Bool) {
            guard challenge == nil else { return }
            let link = insideLink || node.role == "AXLink"
            if !link {
                let own = Self.ownText(node)
                if !own.isEmpty {
                    if let kind = liveChallengeKind(own) { challenge = kind; return }
                    if wordedGate == nil, let gate = Self.liveGateKind(own) { wordedGate = gate }
                }
            }
            if Self.isFrame(node, path: path) {
                let words = Set(PhraseMatcher.words(node.name))
                if captchaFrameWords.contains(where: words.contains) { challenge = .botCheck; return }
            }
            for (index, child) in node.children.enumerated() {
                visit(child, path: path + [index], insideLink: link)
            }
        }
        visit(webArea, path: [], insideLink: false)
        if let challenge { return .challenge(challenge) }

        let dialogs = webArea.all { Self.isDialog($0) }
        // A dialog holding challenge wording is a challenge, links and all.
        for dialog in dialogs {
            if let kind = liveChallengeKind(dialog.node.policyText().content) { return .challenge(kind) }
        }
        if let wordedGate { return .gate(wordedGate) }

        // 3. A dialog of any extent that holds a field is a gate.
        for dialog in dialogs {
            if dialog.node.first(where: { $0.isSecure }) != nil { return .gate(.secureField) }
            if dialog.node.first(where: { $0.isTextEntry }) != nil { return .gate(.textField) }
        }

        // 4. Content the reviewed page did not have.
        if webArea.first(where: { $0.isSecure }) != nil { return .unexpected(.secureField) }
        let fields = webArea.all { $0.isTextEntry }
        if fields.contains(where: { !subject.declaresTextField($0.node) }) { return .unexpected(.textField) }
        let insideDialog = Set(dialogs.flatMap { dialog in
            dialog.node.all { _ in true }.map { dialog.path + $0.path }
        })
        var declaredFrames: [[Int]] = []
        for frame in webArea.all(where: { _ in true }) where Self.isFrame(frame.node, path: frame.path) {
            // A declared frame, and the document inside it, are expected.
            if declaredFrames.contains(where: { frame.path.starts(with: $0) }) { continue }
            if subject.frames.matches(frame.node) {
                declaredFrames.append(frame.path)
                continue
            }
            // A frame inside a dialog counts at any size. Elsewhere a frame
            // smaller than a challenge widget is a badge; one of unknown
            // size might be anything.
            if insideDialog.contains(frame.path) { return .unexpected(.frame) }
            guard let size = frame.node.frame else { return .unexpected(.frame) }
            if size.width >= Self.liveFrameSize.width && size.height >= Self.liveFrameSize.height {
                return .unexpected(.frame)
            }
        }

        // 5. A sized dialog is an overlay only when the policy declares it.
        let sized = dialogs.filter { Self.isSized($0.node) }
        var declared: [(node: AXNode, path: [Int], overlay: OverlayDeclaration)] = []
        for dialog in sized {
            guard let overlay = subject.overlays.first(where: { $0.container.matches(dialog.node) }) else {
                let controls = dialog.node.all {
                    $0.actions.contains("AXPress") || Self.controlRoles.contains($0.role)
                }.filter { !$0.path.isEmpty }.map { NodeStructure($0.node) }
                return .undeclaredDialog(DialogStructure(
                    containerPath: dialog.path, container: NodeStructure(dialog.node), controls: controls))
            }
            declared.append((dialog.node, dialog.path, overlay))
        }

        // 6. A page that shows neither the marker nor anything the policy
        // declares has not loaded, or is something else.
        let hasMarker = webArea.first { $0.domIdentifier == subject.signedOutMarker } != nil
        let hasDeclared = webArea.first { node in
            (node.isInteractive && subject.declaresAnyClass(node)) || subject.declaresOverlayPart(node)
        } != nil
        if !hasMarker && !hasDeclared { return .unreadable }

        // 7. The declared overlay on top.
        if let top = declared.last {
            return .overlay(declaredOverlay(top.node, at: top.path, declaration: top.overlay))
        }
        return .clear
    }

    /// The facts of a declared overlay. Its close control is the one node
    /// inside it that carries the declared close markup, and only when that
    /// node qualifies as a close control.
    func declaredOverlay(_ dialog: AXNode, at path: [Int], declaration: OverlayDeclaration) -> OverlayFacts {
        var hasAccept = false
        let pressable = dialog.all { $0.actions.contains("AXPress") || Self.controlRoles.contains($0.role) }
        for control in pressable where !control.path.isEmpty {
            let text = control.node.policyText()
            if policy.isAcceptStyle(text) || policy.isRefused(text) { hasAccept = true }
        }
        let marked = dialog.all { declaration.close.matches($0) }.filter { !$0.path.isEmpty }
        var close: [Int]?
        if marked.count == 1, policy.declaredCloseQualifies(marked[0].node) {
            close = path + marked[0].path
        }
        return OverlayFacts(
            containerPath: path, closeControlPath: close, hasAcceptControl: hasAccept,
            frame: Self.extent(of: dialog), declared: true)
    }
}
