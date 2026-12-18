import XCTest
@testable import A11yProbeKit

private func button(_ name: String, enabled: Bool? = true, id: String? = nil) -> AXNode {
    AXNode(role: "AXButton", label: name, domIdentifier: id, enabled: enabled, actions: ["AXPress"])
}

private func staticText(_ text: String) -> AXNode {
    AXNode(role: "AXStaticText", text: text)
}

private let readySession = LiveSession(
    signedOut: .signedOut, fixtureParityPassed: true, targetValid: true,
    actionsTaken: 0, secondsSinceLastAction: nil)

final class LiveActionPolicyTests: XCTestCase {
    private let policy = LiveActionPolicy.standard

    private func decide(
        _ actionClass: LiveActionClass?,
        _ control: AXNode,
        _ session: LiveSession = readySession
    ) -> PolicyDecision {
        policy.decide(actionClass: actionClass, control: control, session: session)
    }

    // MARK: Allowed actions

    func testAllowsEachAllowedActionOnAnOrdinaryControl() {
        XCTAssertEqual(decide(.addSelection, button("Harbor City to win, 2.10")), .allow)
        XCTAssertEqual(decide(.removeSelection, button("Remove Harbor City to win")), .allow)
        XCTAssertEqual(decide(.toggleSection, button("Match result markets")), .allow)
        XCTAssertEqual(decide(.switchTab, button("Parlay")), .allow)
        XCTAssertEqual(decide(.dismissOverlay, button("Close")), .allow)
        XCTAssertEqual(
            decide(.enterStake, AXNode(role: "AXTextField", label: "Stake", enabled: true)), .allow)
    }

    func testAllowsAnUnrepairedControlThatHasNoNameYet() {
        // The barrier itself: a clickable group whose only text is the price.
        let cell = AXNode(role: "AXGroup", domIdentifier: "odds-home", children: [staticText("2.10")])
        XCTAssertEqual(decide(.addSelection, cell), .allow)
    }

    // MARK: Refusals that no rule can override

    func testRefusesWhenNoActionClassIsDeclared() {
        XCTAssertEqual(decide(nil, button("Harbor City to win, 2.10")), .refuse(.noActionClass))
    }

    func testRefusesThePlaceBetControlUnderEveryActionClass() {
        for name in ["Place Bet", "PLACE BET $5.00", "Place bets", "Confirm bet", "Bet now", "Place wager"] {
            for actionClass in LiveActionClass.allCases {
                XCTAssertEqual(
                    decide(actionClass, button(name)), .refuse(.refusedControl),
                    "\(name) under \(actionClass.rawValue)")
            }
        }
    }

    func testRefusesLogInSignUpAndAccountMoneyControls() {
        for name in [
            "Log In", "Login", "Sign in", "Log in to place bet", "Sign Up", "Join Now",
            "Create account", "Deposit", "Withdraw", "Add funds", "Cash out",
            "Verify your identity", "Enable location", "Payment methods", "Forgot password?",
        ] {
            XCTAssertEqual(decide(.addSelection, button(name)), .refuse(.refusedControl), name)
            XCTAssertEqual(decide(.dismissOverlay, button(name)), .refuse(.refusedControl), name)
        }
    }

    func testRefusalReadsDescendantTextNotOnlyTheName() {
        // An unlabelled control whose visible text gives it away.
        let unnamed = AXNode(role: "AXGroup", children: [staticText("Place Bet")])
        XCTAssertEqual(decide(.addSelection, unnamed), .refuse(.refusedControl))
    }

    func testARuleCannotRelabelARefusedControlIntoAnAllowedOne() {
        // A repaired name is still read from the live node, where the visible
        // text remains.
        let mislabelled = AXNode(
            role: "AXButton", label: "Add selection", actions: ["AXPress"],
            children: [staticText("Log in to place bet")])
        XCTAssertEqual(decide(.addSelection, mislabelled), .refuse(.refusedControl))
    }

    func testRefusesSecureAndDisabledControls() {
        let secure = AXNode(role: "AXTextField", subrole: "AXSecureTextField", label: "Stake")
        XCTAssertEqual(decide(.enterStake, secure), .refuse(.secureField))
        XCTAssertEqual(
            decide(.addSelection, button("Harbor City to win", enabled: false)), .refuse(.disabled))
    }

    func testWholeWordMatchingDoesNotRefuseLookalikes() {
        // "login" inside another word, or "bet" alone, is not a refused phrase.
        XCTAssertEqual(decide(.toggleSection, button("Bet slip")), .allow)
        XCTAssertEqual(decide(.addSelection, button("Depositors United to win, 3.40")), .allow)
        XCTAssertEqual(decide(.switchTab, button("Singles")), .allow)
    }

    // MARK: Stake entry

    func testStakeEntryNeedsAnIdentifiedStakeField() {
        XCTAssertEqual(
            decide(.enterStake, AXNode(role: "AXTextField", placeholder: "Wager amount")), .allow)
        XCTAssertEqual(
            decide(.enterStake, AXNode(role: "AXTextField", label: "Promo code")),
            .refuse(.notAStakeField))
        XCTAssertEqual(
            decide(.enterStake, AXNode(role: "AXTextField")), .refuse(.notAStakeField))
        XCTAssertEqual(decide(.enterStake, button("Stake")), .refuse(.wrongRoleForClass))
        XCTAssertEqual(
            decide(.enterStake, AXNode(role: "AXTextField", label: "Password")),
            .refuse(.refusedControl))
        XCTAssertEqual(
            decide(.addSelection, AXNode(role: "AXTextField", label: "Stake")),
            .refuse(.wrongRoleForClass))
    }

    // MARK: Overlays

    func testOverlayDismissalUsesOnlyACloseStyleControl() {
        for name in ["Close", "Close dialog", "Dismiss", "No thanks", "Not now", "Maybe later", "×", "X", "Decline"] {
            XCTAssertEqual(decide(.dismissOverlay, button(name)), .allow, name)
        }
        for name in ["Claim offer", "Accept all", "I agree", "Allow", "Opt in", "Get started", "OK", "Yes", "Continue"] {
            XCTAssertEqual(decide(.dismissOverlay, button(name)), .refuse(.acceptStyleControl), name)
        }
        XCTAssertEqual(decide(.dismissOverlay, button("Learn more")), .refuse(.notACloseControl))
        // An icon-only close control: no name, no text. The declaring rule
        // identifies it.
        XCTAssertEqual(decide(.dismissOverlay, AXNode(role: "AXGroup", actions: ["AXPress"])), .allow)
        XCTAssertEqual(decide(.dismissOverlay, button("")), .allow)
        // No text does not excuse a text field or a secure field.
        XCTAssertEqual(decide(.dismissOverlay, AXNode(role: "AXTextField")), .refuse(.wrongRoleForClass))
        XCTAssertEqual(decide(.dismissOverlay, button("Close and claim offer")), .refuse(.acceptStyleControl))
    }

    // MARK: Session preconditions

    func testRefusesUnlessSignedOutIsVerified() {
        for state in [SignedOutState.signedIn, .ambiguous] {
            var session = readySession
            session.signedOut = state
            XCTAssertEqual(
                decide(.addSelection, button("Harbor City to win"), session), .refuse(.notSignedOut))
        }
    }

    func testRefusesBeforeFixtureParityAndOnAnInvalidTarget() {
        var session = readySession
        session.fixtureParityPassed = false
        XCTAssertEqual(
            decide(.addSelection, button("Harbor City to win"), session),
            .refuse(.fixtureParityMissing))
        session = readySession
        session.targetValid = false
        XCTAssertEqual(
            decide(.addSelection, button("Harbor City to win"), session), .refuse(.targetInvalid))
    }

    func testEnforcesTheActionBudgetAndPace() {
        var session = readySession
        session.actionsTaken = policy.actionBudget
        XCTAssertEqual(
            decide(.addSelection, button("Harbor City to win"), session), .refuse(.budgetExhausted))
        session = readySession
        session.actionsTaken = 1
        session.secondsSinceLastAction = 0.2
        XCTAssertEqual(
            decide(.addSelection, button("Harbor City to win"), session), .refuse(.tooSoon))
        session.secondsSinceLastAction = 2.0
        XCTAssertEqual(decide(.addSelection, button("Harbor City to win"), session), .allow)
    }
}

final class SubjectMarkersTests: XCTestCase {
    private let markers = SubjectMarkers.generic

    func testSignedOutWhenALogInControlIsPresent() {
        let tree = AXNode(role: "AXWebArea", children: [button("Log In"), button("Sign Up")])
        XCTAssertEqual(markers.evaluate(tree), .signedOut)
    }

    func testSignedInWinsOverSignedOut() {
        let tree = AXNode(role: "AXWebArea", children: [button("Log In"), button("Log out")])
        XCTAssertEqual(markers.evaluate(tree), .signedIn)
    }

    func testAmbiguousWhenNeitherMarkerIsPresent() {
        let tree = AXNode(role: "AXWebArea", children: [button("Odds"), staticText("Log in to see offers")])
        XCTAssertEqual(markers.evaluate(tree), .ambiguous)
    }

    func testMarketingCopyAboutAccountsIsNotASignedInSession() {
        let tree = AXNode(
            role: "AXWebArea",
            children: [
                staticText("Log out of the ordinary. Manage my account and deposit today."),
                button("Log In"),
            ])
        XCTAssertEqual(markers.evaluate(tree), .signedOut)
    }
}

final class TargetGuardTests: XCTestCase {
    private let pin = TargetPin(
        bundleID: "com.google.Chrome", pid: 4242, windowID: 77,
        allowedOrigins: ["http://127.0.0.1:41731"])

    private func observation() -> TargetObservation {
        TargetObservation(
            pinnedProcessAlive: true, pinnedProcessBundleID: "com.google.Chrome",
            frontmostPID: 4242, pinnedWindowPresent: true, pinnedWindowIsFocused: true,
            webAreaURL: "http://127.0.0.1:41731/odds-cell.html?x=1#frag",
            systemDialogPresent: false)
    }

    func testAValidPinPasses() {
        XCTAssertNil(TargetGuard.check(pin: pin, observation: observation(), forInput: true))
    }

    func testEachWayTheTargetCanChangeInvalidatesIt() {
        var o = observation()
        o.pinnedProcessAlive = false
        XCTAssertEqual(TargetGuard.check(pin: pin, observation: o, forInput: true), .processGone)

        o = observation()
        o.pinnedProcessBundleID = "com.apple.Safari"
        XCTAssertEqual(TargetGuard.check(pin: pin, observation: o, forInput: true), .processReplaced)

        o = observation()
        o.pinnedWindowPresent = false
        XCTAssertEqual(TargetGuard.check(pin: pin, observation: o, forInput: true), .windowGone)

        o = observation()
        o.frontmostPID = 999
        XCTAssertEqual(TargetGuard.check(pin: pin, observation: o, forInput: true), .notFrontmost)

        o = observation()
        o.pinnedWindowIsFocused = false
        XCTAssertEqual(TargetGuard.check(pin: pin, observation: o, forInput: true), .windowNotFocused)

        o = observation()
        o.systemDialogPresent = true
        XCTAssertEqual(TargetGuard.check(pin: pin, observation: o, forInput: true), .systemDialog)

        o = observation()
        o.webAreaURL = nil
        XCTAssertEqual(TargetGuard.check(pin: pin, observation: o, forInput: true), .noWebArea)
    }

    func testNavigationOffTheAllowedOriginsInvalidatesTheTarget() {
        for url in [
            "http://127.0.0.1:41732/odds-cell.html",       // other port
            "http://localhost:41731/odds-cell.html",       // other host
            "https://127.0.0.1:41731/odds-cell.html",      // other scheme
            "http://127.0.0.1:41731.evil.example/",        // lookalike
            "http://user@127.0.0.1:41731/",                // user-info
            "about:blank", "file:///etc/passwd",
        ] {
            var o = observation()
            o.webAreaURL = url
            let failure = TargetGuard.check(pin: pin, observation: o, forInput: true)
            XCTAssertNotNil(failure, url)
        }
    }

    func testObservationMayRunInTheBackgroundButInputMayNot() {
        var o = observation()
        o.frontmostPID = 999
        o.pinnedWindowIsFocused = false
        XCTAssertNil(TargetGuard.check(pin: pin, observation: o, forInput: false))
        XCTAssertEqual(TargetGuard.check(pin: pin, observation: o, forInput: true), .notFrontmost)
    }

    func testOriginNormalization() {
        XCTAssertEqual(Origin.of("https://Example.COM:443/a?b#c"), "https://example.com")
        XCTAssertEqual(Origin.of("http://127.0.0.1:41731/x"), "http://127.0.0.1:41731")
        XCTAssertEqual(Origin.of("http://example.com:80/"), "http://example.com")
        XCTAssertNil(Origin.of("javascript:alert(1)"))
        XCTAssertNil(Origin.of("http://user:pw@example.com/"))
    }
}

final class PageClassifierTests: XCTestCase {
    private let classifier = PageClassifier.standard

    private func fullPage(extra: [AXNode] = []) -> AXNode {
        // A page with plenty of content, so it is not a bare interstitial.
        let rows = (0..<160).map { button("Selection \($0), 2.\($0 % 90 + 10)") }
        return AXNode(role: "AXWebArea", title: "Today's matches", children: rows + extra)
    }

    func testAFullPageWithNothingInTheWayIsClear() {
        XCTAssertEqual(classifier.classify(fullPage()), .clear)
    }

    func testAPromoOverlayIsAnOverlayNotAChallenge() {
        let promo = AXNode(
            role: "AXGroup", subrole: "AXApplicationDialog", label: "Welcome offer",
            children: [
                staticText("Bet 5, get 200 in bonus bets. New customers only."),
                button("Claim offer"),
                button("Close"),
            ])
        guard case .overlay(let facts) = classifier.classify(fullPage(extra: [promo])) else {
            return XCTFail("a promotional dialog must classify as an overlay")
        }
        XCTAssertEqual(facts.containerPath, [160])
        XCTAssertEqual(facts.closeControlPath, [160, 2])
        XCTAssertTrue(facts.hasAcceptControl)
    }

    func testACookieBannerWithARejectControlIsAnOverlay() {
        let banner = AXNode(
            role: "AXGroup", subrole: "AXApplicationDialog", label: "Cookies",
            children: [button("Accept all"), button("Reject all")])
        guard case .overlay(let facts) = classifier.classify(fullPage(extra: [banner])) else {
            return XCTFail("a cookie banner must classify as an overlay")
        }
        XCTAssertEqual(facts.closeControlPath, [160, 1])
    }

    func testAnOverlayWithOnlyAnAcceptControlHasNoClosePath() {
        let gate = AXNode(
            role: "AXGroup", subrole: "AXApplicationDialog", label: "Terms updated",
            children: [button("I agree")])
        guard case .overlay(let facts) = classifier.classify(fullPage(extra: [gate])) else {
            return XCTFail("expected an overlay")
        }
        XCTAssertNil(facts.closeControlPath)
        XCTAssertTrue(facts.hasAcceptControl)
    }

    func testALogInDialogOffersNoClosePathThroughItsLogInButton() {
        let login = AXNode(
            role: "AXGroup", subrole: "AXApplicationDialog", label: "Welcome back",
            children: [button("Log In"), button("Sign Up")])
        guard case .overlay(let facts) = classifier.classify(fullPage(extra: [login])) else {
            return XCTFail("expected an overlay")
        }
        XCTAssertNil(facts.closeControlPath)
    }

    func testABareBotCheckPageIsAChallenge() {
        let page = AXNode(
            role: "AXWebArea", title: "Just a moment",
            children: [staticText("Verify you are human by completing the action below.")])
        XCTAssertEqual(classifier.classify(page), .challenge(.botCheck))
    }

    func testAnAccessDeniedPageIsAChallenge() {
        let page = AXNode(
            role: "AXWebArea", title: "Access Denied",
            children: [staticText("You don't have permission to access this resource.")])
        XCTAssertEqual(classifier.classify(page), .challenge(.accessDenied))
    }

    func testAGeoBlockInADialogOnAFullPageIsAChallenge() {
        let dialog = AXNode(
            role: "AXGroup", subrole: "AXApplicationAlertDialog", label: "Location",
            children: [staticText("This product is not available in your location."), button("Close")])
        XCTAssertEqual(classifier.classify(fullPage(extra: [dialog])), .challenge(.geoBlock))
    }

    func testACaptchaFrameIsAChallengeEvenOnAFullPage() {
        let frame = AXNode(role: "AXGroup", subrole: "AXIFrame", label: "reCAPTCHA challenge")
        XCTAssertEqual(classifier.classify(fullPage(extra: [frame])), .challenge(.botCheck))
    }

    func testFooterDisclaimerWordsOnAFullPageAreNotAChallenge() {
        // The same words as a geo block, but as ordinary small print.
        let footer = staticText(
            "Eligibility restrictions apply. Not available in your state? See terms. Security check our policy.")
        XCTAssertEqual(classifier.classify(fullPage(extra: [footer])), .clear)
    }

    func testADialogWithNoSizeOnScreenIsNotAnOverlay() {
        // Measured on a live page: an alert dialog that is always in the
        // tree, zero pixels tall, inside an empty panel.
        let stray = AXNode(
            role: "AXGroup", subrole: "AXApplicationAlertDialog", label: "Confirm clear all selections",
            frame: .init(x: 863, y: 275, width: 343, height: 0),
            children: [button("Cancel"), button("Clear All")])
        XCTAssertEqual(classifier.classify(fullPage(extra: [stray])), .clear)
    }

    func testAZeroSizeDialogCannotRaiseAChallengeEither() {
        let stray = AXNode(
            role: "AXGroup", subrole: "AXApplicationAlertDialog", label: "Security check",
            frame: .init(x: 0, y: 0, width: 0, height: 0),
            children: [staticText("Verify you are human")])
        XCTAssertEqual(classifier.classify(fullPage(extra: [stray])), .clear)
    }

    func testAnOverlayBlocksOnlyWhatItCovers() {
        let promo = AXNode(
            role: "AXGroup", subrole: "AXApplicationDialog", label: "Welcome offer",
            frame: .init(x: 100, y: 100, width: 400, height: 300),
            children: [button("Close")])
        guard case .overlay(let facts) = classifier.classify(fullPage(extra: [promo])) else {
            return XCTFail("expected an overlay")
        }
        var under = button("Selection under the overlay")
        under.frame = .init(x: 200, y: 200, width: 80, height: 30)
        var beside = button("Selection beside the overlay")
        beside.frame = .init(x: 700, y: 200, width: 80, height: 30)
        XCTAssertTrue(facts.covers(under))
        XCTAssertFalse(facts.covers(beside))
        // With no geometry to go on, assume it is in the way.
        XCTAssertTrue(facts.covers(button("No frame")))
    }

    func testAChallengeIsNeverMistakenForADismissableOverlay() {
        let dialog = AXNode(
            role: "AXGroup", subrole: "AXApplicationDialog", label: "Security check",
            children: [staticText("Press and hold to verify you are human."), button("Close")])
        XCTAssertEqual(classifier.classify(fullPage(extra: [dialog])), .challenge(.botCheck))
    }
}

final class AXNodeTests: XCTestCase {
    func testStorageRedactionDropsValuesAndEmptiesSecureFields() {
        let tree = AXNode(
            role: "AXWebArea",
            children: [
                AXNode(role: "AXTextField", label: "Stake", value: "50"),
                AXNode(
                    role: "AXTextField", subrole: "AXSecureTextField", label: "Password",
                    placeholder: "hunter2", value: "hunter2",
                    children: [staticText("hunter2")]),
            ])
        let data = try! JSONEncoder().encode(tree.redactedForStorage())
        let text = String(decoding: data, as: UTF8.self)
        XCTAssertFalse(text.contains("hunter2"))
        XCTAssertFalse(text.contains("\"50\""))
        XCTAssertTrue(text.contains("[secure field]"))
        XCTAssertTrue(text.contains("Stake"))
    }

    func testProjectionKeepsMeaningAndDropsGeometry() {
        let left = AXNode(
            role: "AXButton", label: "Home win, 2.10", domIdentifier: "a", expanded: false,
            actions: ["AXPress"], frame: .init(x: 1, y: 2, width: 3, height: 4))
        var right = left
        right.frame = .init(x: 100, y: 200, width: 30, height: 40)
        right.domIdentifier = "b"
        XCTAssertTrue(ProjectionDiff.compare(ProjectedNode(left), ProjectedNode(right)).isEmpty)

        right.expanded = true
        right.actions = []
        let differences = ProjectionDiff.compare(ProjectedNode(left), ProjectedNode(right))
        XCTAssertEqual(Set(differences.map(\.field)), ["expanded", "actions"])
    }

    func testProjectionReportsRoleNameAndStructureDifferences() {
        let safari = AXNode(role: "AXWebArea", children: [AXNode(role: "AXButton", label: "Save")])
        let chrome = AXNode(
            role: "AXWebArea",
            children: [AXNode(role: "AXGroup", label: "Save"), AXNode(role: "AXStaticText", text: "x")])
        let fields = ProjectionDiff.compare(ProjectedNode(safari), ProjectedNode(chrome)).map(\.field)
        XCTAssertTrue(fields.contains("childCount"))
        XCTAssertTrue(fields.contains("role"))
    }

    func testDescriptiveTextIsBounded() {
        let big = AXNode(
            role: "AXGroup",
            children: (0..<500).map { staticText("word\($0) " + String(repeating: "y", count: 40)) })
        XCTAssertLessThanOrEqual(big.descriptiveText(limit: 400).count, 400 + 60)
    }
}
