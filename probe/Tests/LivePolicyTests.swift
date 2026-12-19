import XCTest
@testable import A11yProbeKit

// The inputs in this file marked "D-007" are the ones an adversarial review
// fed to the policy and found it allowed. Each is kept here as a test.

private func button(
    _ name: String, enabled: Bool? = true, id: String? = nil, classes: [String]? = nil,
    frame: AXNode.Frame? = nil
) -> AXNode {
    AXNode(
        role: "AXButton", label: name, domIdentifier: id, domClasses: classes, enabled: enabled,
        actions: ["AXPress"], frame: frame)
}

private func link(_ name: String, url: String? = nil) -> AXNode {
    AXNode(role: "AXLink", label: name, enabled: true, actions: ["AXPress"], url: url)
}

private func staticText(_ text: String) -> AXNode {
    AXNode(role: "AXStaticText", text: text)
}

private func heading(_ text: String) -> AXNode {
    AXNode(role: "AXHeading", children: [staticText(text)])
}

private func dialog(_ label: String, _ children: [AXNode], alert: Bool = false, frame: AXNode.Frame? = nil) -> AXNode {
    AXNode(
        role: "AXGroup", subrole: alert ? "AXApplicationAlertDialog" : "AXApplicationDialog",
        label: label, frame: frame, children: children)
}

/// A page with plenty of content, so it is not a bare interstitial.
private func fullPage(_ extra: [AXNode] = [], title: String = "Today's matches") -> AXNode {
    let rows = (0..<160).map { button("Selection \($0), 2.\($0 % 90 + 10)") }
    return AXNode(role: "AXWebArea", title: title, children: rows + extra)
}

private func nest(_ node: AXNode, _ depth: Int) -> AXNode {
    var current = node
    for _ in 0..<depth { current = AXNode(role: "AXGroup", children: [current]) }
    return current
}

private let icon = AXNode.Frame(x: 600, y: 120, width: 32, height: 32)

private let readySession = LiveSession(
    signedOut: .signedOut, fixtureParityPassed: true, targetValid: true,
    actionsTaken: 0, secondsSinceLastAction: nil)

/// A subject written the way a reviewed policy file is.
private let subject = SubjectPolicy(
    origin: "https://sportsbook.example",
    signedOutMarker: "header-log-in",
    signedOutLandmark: "AXLandmarkBanner",
    bannerControlIDs: ["header-sign-up", "header-menu"],
    bannerControlsWithoutID: ["AXLink": 1],
    classes: [
        "add-selection": ["odds-button"],
        "remove-selection": ["odds-button"],
        "toggle-section": ["slip-header"],
        "switch-tab": ["slip-tab"],
        "enter-stake": ["stake-input"],
    ],
    stakeContainers: Markup(classes: ["slip-stake"]),
    paths: ["/"])

private func oddsToggle(_ name: String = "+105", checked: String? = "0", classes: [String]? = ["odds-button"]) -> AXNode {
    AXNode(
        role: "AXCheckBox", subrole: "AXToggleButton", label: name, domClasses: classes, enabled: true,
        checked: checked, actions: ["AXPress"])
}

final class LiveActionPolicyTests: XCTestCase {
    private let policy = LiveActionPolicy.standard

    private func decide(
        _ actionClass: LiveActionClass?,
        _ control: AXNode,
        _ session: LiveSession = readySession
    ) -> PolicyDecision {
        policy.decide(actionClass: actionClass, control: control, session: session)
    }

    private func decideLive(
        _ actionClass: LiveActionClass?,
        _ control: AXNode,
        path: [Int] = [0],
        condition: PageCondition = .clear,
        subject liveSubject: SubjectPolicy? = subject,
        session: LiveSession = readySession
    ) -> PolicyDecision {
        policy.decide(
            actionClass: actionClass,
            context: ActionContext(
                control: control, path: path, condition: condition, isLive: true, subject: liveSubject),
            session: session)
    }

    private func isAllowed(_ decision: PolicyDecision) -> Bool { decision == .allow }

    // MARK: Allowed actions on a local fixture

    func testAllowsEachAllowedActionOnAnOrdinaryFixtureControl() {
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

    func testWholeWordMatchingDoesNotRefuseLookalikes() {
        // "login" inside another word, or "bet" in "Bet slip", is not a refusal.
        XCTAssertEqual(decide(.toggleSection, button("Bet slip")), .allow)
        XCTAssertEqual(decide(.addSelection, button("Depositors United to win, 3.40")), .allow)
        XCTAssertEqual(decide(.switchTab, button("Singles")), .allow)
        XCTAssertEqual(decide(.addSelection, button("Moneyline, Harbor City, +105")), .allow)
    }

    // MARK: Positive identification (D-007 B1, minimum fix 2)

    func testAddSelectionNeedsAPrice() {
        XCTAssertEqual(decide(.addSelection, button("Harbor City to win")), .refuse(.notIdentified))
        XCTAssertEqual(decide(.addSelection, button("Match result markets")), .refuse(.notIdentified))
        XCTAssertEqual(decide(.addSelection, link("Harbor City, 2.10")), .refuse(.wrongRoleForClass))
    }

    func testOnALiveSubjectEachClassNeedsItsDeclaredMarkupAndState() {
        // The declared odds toggle, not yet pressed.
        XCTAssertEqual(decideLive(.addSelection, oddsToggle()), .allow)
        // The same control with another class, as an index shift would give.
        XCTAssertEqual(
            decideLive(.addSelection, oddsToggle(classes: ["promo-tile"])), .refuse(.classNotDeclared))
        XCTAssertEqual(decideLive(.addSelection, oddsToggle(classes: nil)), .refuse(.classNotDeclared))
        // Declared class but no toggle state, or already pressed.
        XCTAssertEqual(decideLive(.addSelection, oddsToggle(checked: nil)), .refuse(.notIdentified))
        XCTAssertEqual(decideLive(.addSelection, oddsToggle(checked: "1")), .refuse(.notIdentified))
        // Removing is pressing a pressed toggle.
        XCTAssertEqual(decideLive(.removeSelection, oddsToggle(checked: "1")), .allow)
        XCTAssertEqual(decideLive(.removeSelection, oddsToggle(checked: "0")), .refuse(.notIdentified))

        // A section toggle says whether it is open.
        let header = AXNode(
            role: "AXButton", label: "Bet slip", domClasses: ["slip-header"], enabled: true,
            expanded: true, actions: ["AXPress"])
        XCTAssertEqual(decideLive(.toggleSection, header), .allow)
        var stateless = header
        stateless.expanded = nil
        XCTAssertEqual(decideLive(.toggleSection, stateless), .refuse(.notIdentified))

        // A tab says whether it is selected.
        let tab = AXNode(
            role: "AXRadioButton", label: "Parlay", domClasses: ["slip-tab"], enabled: true,
            selected: false, actions: ["AXPress"])
        XCTAssertEqual(decideLive(.switchTab, tab), .allow)
        var plain = tab
        plain.selected = nil
        XCTAssertEqual(decideLive(.switchTab, plain), .refuse(.notIdentified))
    }

    func testALiveSubjectWithNoReviewedPolicyAllowsNothing() {
        for actionClass in LiveActionClass.allCases {
            XCTAssertEqual(
                decideLive(actionClass, oddsToggle(), subject: nil), .refuse(.noSubjectPolicy),
                actionClass.rawValue)
        }
    }

    func testAClassTheSubjectDoesNotDeclareAllowsNothing() {
        var narrow = subject
        narrow.classes = ["add-selection": ["odds-button"]]
        XCTAssertEqual(decideLive(.addSelection, oddsToggle(), subject: narrow), .allow)
        XCTAssertEqual(
            decideLive(.removeSelection, oddsToggle(checked: "1"), subject: narrow), .refuse(.classNotDeclared))
    }

    // MARK: Refusals that no rule and no runner can override (D-007 B1)

    func testRefusesWhenNoActionClassIsDeclared() {
        XCTAssertEqual(decide(nil, button("Harbor City to win, 2.10")), .refuse(.noActionClass))
    }

    /// D-007 B1 "by name": every name the review found allowed.
    static let consequentialNames = [
        // place bet
        "Place Bet", "Place 2 Bets", "Place Parlay", "Place Parlay Bet", "Place Bet $10.00",
        "Place $10 Bet", "Bet $10 to win $21", "Submit", "Submit Wager", "Submit Bets", "Confirm",
        "Confirm Bets", "Confirm & Place", "Place", "Wager", "Place Wagers", "Lock in bet", "Bet",
        "Place\u{200B} Bet", "Pla\u{00AD}ce Bet", "PLACE\u{00A0}BET", "Place-Bet", "PlaceBet",
        "PLACE BET $5.00", "Place bets", "Confirm bet", "Bet now", "Place wager",
        // log in and sign up
        "Log In", "LOG-IN", "LogIn", "Log me in", "Login", "Sign in", "Sign-in", "Sign In / Join",
        "Member Login", "Log in to place bet", "Sign Up", "Join", "Join Today", "Join Now",
        "Get Started", "Create account", "Create Free Account", "Open Account", "Register",
        "Registration", "Sign me up", "Become a member", "Play Now", "Claim Bonus",
        "Bet $5, Get $200", "Enroll", "Forgot password?",
        // deposit and payment
        "Deposit", "Deposits", "Make a Deposit", "Fund Account", "Add funds", "Add Money",
        "Add Cash", "Top Up", "Pay", "Pay Now", "Payments", "Payment", "Payment methods", "Billing",
        "Add Card", "Credit Card", "PayPal", "Apple Pay", "Buy", "Purchase", "Cashier", "Banking",
        "Transfer", "Withdraw", "Cash out",
        // identity, age, location
        "Verify", "Verified", "Verify Identity", "Verify your identity", "Confirm your age",
        "I am 21 or older", "Yes, I'm 21+", "Enter Birthday", "Date of Birth", "SSN", "Upload ID",
        "ID Check", "KYC", "Use My Location", "Locate Me", "Share Location", "Enable location",
        "Allow Location Access", "Check Eligibility", "Geolocate", "Geolocation",
        "Turn On Location Services", "Responsible Gaming Limits",
    ]

    func testNoClassAllowsAConsequentialControlByName() {
        for name in Self.consequentialNames {
            for actionClass in LiveActionClass.allCases {
                let decision = decide(actionClass, button(name))
                XCTAssertFalse(isAllowed(decision), "\(name) under \(actionClass.rawValue)")
            }
            // And it is refused for what it is, not for want of a price.
            XCTAssertTrue(
                [.refuse(.refusedControl), .refuse(.acceptStyleControl)].contains(decide(.toggleSection, button(name))),
                name)
        }
    }

    func testAcceptStyleControlsAreRefusedUnderEveryClass() {
        // D-007 B1 minimum fix 1: the accept list is not for one class only.
        for name in ["Accept all", "I agree", "Allow", "Opt in", "Get offer", "Continue", "Enable", "OK", "Yes", "Got it", "Apply"] {
            for actionClass in LiveActionClass.allCases {
                XCTAssertFalse(isAllowed(decide(actionClass, button(name))), "\(name) under \(actionClass.rawValue)")
            }
        }
    }

    func testALookalikeSpellingCannotBeRead() {
        // "Plасе Bet" with Cyrillic letters in the first word.
        let spoofed = button("Pl\u{0430}\u{0441}\u{0435} Bet")
        for actionClass in LiveActionClass.allCases {
            XCTAssertFalse(isAllowed(decide(actionClass, spoofed)), actionClass.rawValue)
        }
        XCTAssertEqual(decide(.toggleSection, spoofed), .refuse(.unverifiable))
    }

    func testWordsTheListDoesNotKnowAreStillNotIdentified() {
        // The refusal list is English and cannot be complete. On a live
        // subject a control passes only by its declared markup and state.
        // (D-009 N6: "New here? Start" is now refused by name, so a phrase in
        // another language stands in for it.)
        XCTAssertEqual(decide(.toggleSection, button("New here? Start")), .refuse(.refusedControl))
        for name in ["Logga in", "Iniciar sesión", "Nouveau ici ? Commencez"] {
            XCTAssertEqual(decide(.addSelection, button(name)), .refuse(.notIdentified), name)
            XCTAssertEqual(decideLive(.toggleSection, button(name)), .refuse(.classNotDeclared), name)
            XCTAssertEqual(decideLive(.addSelection, button(name)), .refuse(.classNotDeclared), name)
        }
    }

    /// D-007 B1 "by text the check never sees".
    func testRefusalReadsEverythingTheControlSaysAboutItself() {
        let longPreamble = String(repeating: "Leg ", count: 110)
        let hidden: [(String, AXNode)] = [
            ("after 440 characters of label",
             AXNode(role: "AXButton", label: longPreamble, enabled: true, actions: ["AXPress"], children: [staticText("Place Bet")])),
            ("nested seven groups deep",
             AXNode(role: "AXButton", enabled: true, actions: ["AXPress"], children: [nest(staticText("Log In"), 6)])),
            ("held only in the value",
             AXNode(role: "AXButton", value: "Place Bet", enabled: true, actions: ["AXPress"])),
            ("held only in the role description",
             AXNode(role: "AXButton", roleDescription: "place bet button", enabled: true, actions: ["AXPress"])),
            ("only in the DOM id", button("", id: "place-bet-button")),
            ("only in a DOM class", button("", classes: ["btn", "btn-login"])),
            ("split across the label and child text",
             AXNode(role: "AXButton", label: "Bet", enabled: true, actions: ["AXPress"], children: [staticText("Place"), staticText("Bet")])),
            ("on an image child",
             AXNode(role: "AXButton", enabled: true, actions: ["AXPress"], children: [AXNode(role: "AXImage", label: "Place Bet")])),
            ("an unlabelled group", AXNode(role: "AXGroup", children: [staticText("Place Bet")])),
        ]
        for (label, node) in hidden {
            for actionClass in LiveActionClass.allCases {
                XCTAssertEqual(decide(actionClass, node), .refuse(.refusedControl), "\(label), \(actionClass.rawValue)")
            }
        }
        // A link that goes to a sign-up page, with no name at all.
        let signup = link("", url: "https://sportsbook.example/signup")
        for actionClass in LiveActionClass.allCases {
            XCTAssertFalse(isAllowed(decide(actionClass, signup)), actionClass.rawValue)
        }
    }

    func testAControlWhoseTextWasCutOffCannotBeJudged() {
        // The capture cap removed its children.
        let cut = AXNode(role: "AXButton", enabled: true, actions: ["AXPress"], truncated: true)
        // The cap fell somewhere inside it.
        let cutInside = AXNode(
            role: "AXButton", label: "Harbor City, 2.10", enabled: true, actions: ["AXPress"],
            children: [AXNode(role: "AXGroup", truncated: true)])
        // More text than the policy will read.
        let endless = AXNode(
            role: "AXButton", label: "2.10", enabled: true, actions: ["AXPress"],
            children: (0..<400).map { staticText("filler \($0) " + String(repeating: "y", count: 40)) })
        for node in [cut, cutInside, endless] {
            for actionClass in LiveActionClass.allCases {
                XCTAssertEqual(decide(actionClass, node), .refuse(.unverifiable), actionClass.rawValue)
            }
        }
    }

    func testARuleCannotRelabelARefusedControlIntoAnAllowedOne() {
        // A repaired name is still read from the live node, where the visible
        // text remains.
        let mislabelled = AXNode(
            role: "AXButton", label: "Add selection, 2.10", actions: ["AXPress"],
            children: [staticText("Log in to place bet")])
        XCTAssertEqual(decide(.addSelection, mislabelled), .refuse(.refusedControl))
    }

    func testRefusesSecureAndDisabledControls() {
        let secure = AXNode(role: "AXTextField", subrole: "AXSecureTextField", label: "Stake")
        XCTAssertEqual(decide(.enterStake, secure), .refuse(.secureField))
        XCTAssertEqual(
            decide(.addSelection, button("Harbor City to win, 2.10", enabled: false)), .refuse(.disabled))
    }

    // MARK: Stake entry (D-007 B1 "stake")

    func testStakeEntryNeedsAFieldThatSaysItTakesAStake() {
        func field(_ label: String? = nil, placeholder: String? = nil, role: String = "AXTextField") -> AXNode {
            AXNode(role: role, label: label, placeholder: placeholder, enabled: true)
        }
        XCTAssertEqual(decide(.enterStake, field("Stake")), .allow)
        XCTAssertEqual(decide(.enterStake, field(placeholder: "Wager amount")), .allow)
        XCTAssertEqual(decide(.enterStake, field(placeholder: "Wager")), .allow)
        XCTAssertEqual(decide(.enterStake, field("Stake", role: "AXComboBox")), .allow)

        // D-007: a bare "amount" is not a stake, and "risk" is not one either.
        for label in ["Amount", "Amount to send", "Tip amount", "Risk", "Email"] {
            XCTAssertEqual(decide(.enterStake, field(label)), .refuse(.notAStakeField), label)
        }
        for label in ["Deposit amount", "Card amount", "Bonus code — any amount", "SSN last 4 (amount of digits: 4)", "Password",
                      "Promo code"] {
            XCTAssertEqual(decide(.enterStake, field(label)), .refuse(.refusedControl), label)
        }
        XCTAssertEqual(decide(.enterStake, field()), .refuse(.notAStakeField))
        XCTAssertEqual(
            decide(.enterStake, field("Search by stake", role: "AXSearchField")), .refuse(.wrongRoleForClass))
        XCTAssertEqual(decide(.enterStake, button("Stake")), .refuse(.wrongRoleForClass))
        XCTAssertEqual(decide(.addSelection, field("Stake")), .refuse(.wrongRoleForClass))
        // A button may not be called "Wager", whatever a text field may.
        XCTAssertEqual(decide(.toggleSection, button("Wager")), .refuse(.refusedControl))
    }

    // MARK: Closing an overlay (D-007 B2)

    func testACloseControlIsNamedAsOne() {
        for name in ["Close", "Close dialog", "Close offer", "Close this popup", "Dismiss", "No thanks",
                     "Not now", "Maybe later", "Decline", "Decline cookies", "Reject all",
                     "×", "✕", "✖", "✗", "✘", "╳", "❌", "⨯",
                     // D-009 M14: the lead word may come back, in any case.
                     "Close (Esc)", "Close X", "Close dialog close", "CLOSE close"] {
            XCTAssertEqual(decide(.dismissOverlay, button(name)), .allow, name)
        }
        // D-009 N8: "X" is also the draw in a 1X2 market. A letter is a
        // close glyph only on a control the size of an icon.
        for name in ["x", "X"] {
            XCTAssertEqual(decide(.dismissOverlay, button(name, frame: icon)), .allow, name)
            XCTAssertEqual(decide(.dismissOverlay, button(name)), .refuse(.notACloseControl), name)
            XCTAssertEqual(
                decide(.dismissOverlay, button(name, frame: .init(x: 0, y: 0, width: 120, height: 44))),
                .refuse(.notACloseControl), name)
        }
    }

    func testACloseWordInsideAnotherOfferIsNotACloseControl() {
        // D-007 B2 "older, same class of control", and the wider list it ran.
        for name in [
            "Start free trial — cancel anytime", "Skip the line: activate boost", "Close the deal",
            "Close and apply bonus", "Dismiss and enroll", "Don't skip this — redeem",
            "Hide and remind me by email", "Not now, take me to the offer", "Yes, close",
            "Cancel my self-exclusion", "Close account", "Close and log in", "Close and claim offer",
            "Skip to main content", "Skip verification", "Skip sign up", "Hide balance", "Cancel bet",
            "Cancel", "No", "Later", "Remind me later", "Learn more", "Next", "Done", "Save", "Sure",
            "I understand", "Yes please", "Redeem", "Activate", "Unlock", "Apply", "Ok, got it!",
            "Got it", "OK", "Okay!", "Claim offer", "Accept all", "I agree", "Allow", "Opt in",
            "Get started", "Yes", "Continue",
        ] {
            XCTAssertFalse(isAllowed(decide(.dismissOverlay, button(name))), name)
        }
    }

    func testASymbolIsTextAndOnlyACloseGlyphMeansClose() {
        // D-007 B2 hole 1: a tick is an accept control, an arrow a continue.
        for name in ["✓", "✔", "✅", "👍", "→", "›", "»", "+", "♥", "…", "1", "2", "X2", "1X"] {
            XCTAssertEqual(decide(.dismissOverlay, button(name, frame: icon)), .refuse(.notACloseControl), name)
        }
    }

    func testAControlWithNoTextIsNotACloseControlByDefault() {
        // D-007 B2 hole 2: whatever it is.
        let nothing: [(String, AXNode)] = [
            ("a link to a promo", AXNode(role: "AXLink", enabled: true, actions: ["AXPress"], frame: icon, url: "https://sportsbook.example/promos/claim", children: [AXNode(role: "AXImage")])),
            ("a checkbox", AXNode(role: "AXCheckBox", enabled: true, actions: ["AXPress"], frame: icon)),
            ("a radio button", AXNode(role: "AXRadioButton", enabled: true, actions: ["AXPress"], frame: icon)),
            ("a pop-up button", AXNode(role: "AXPopUpButton", enabled: true, actions: ["AXPress"], frame: icon)),
            ("a menu item", AXNode(role: "AXMenuItem", enabled: true, actions: ["AXPress"], frame: icon)),
            ("an accept id and class", button("", id: "claim-offer", classes: ["btn-accept"], frame: icon)),
            ("a place-bet id", button("", id: "place-bet", frame: icon)),
            ("a group with no press action", AXNode(role: "AXGroup", frame: icon)),
            ("a truncated button", AXNode(role: "AXButton", enabled: true, actions: ["AXPress"], frame: icon, truncated: true)),
            ("text seven groups deep", AXNode(role: "AXButton", enabled: true, actions: ["AXPress"], frame: icon, children: [nest(staticText("Claim offer"), 6)])),
            ("a name in the value", AXNode(role: "AXButton", value: "Accept all", enabled: true, actions: ["AXPress"], frame: icon)),
            ("a name in the help text", AXNode(role: "AXButton", help: "Accept all cookies", enabled: true, actions: ["AXPress"], frame: icon)),
            ("a text field", AXNode(role: "AXTextField", enabled: true, frame: icon)),
            ("a button the size of a banner", button("", frame: .init(x: 100, y: 100, width: 600, height: 400))),
            ("a button of unknown size", button("")),
            ("a whitespace name of unknown size", button("  ")),
            ("a disabled icon", button("", enabled: false, frame: icon)),
        ]
        for (label, node) in nothing {
            XCTAssertFalse(isAllowed(decide(.dismissOverlay, node)), label)
            // The classifier uses the same rule to pick.
            XCTAssertFalse(policy.closeCandidate(node).qualifies, label)
        }
    }

    func testATextlessIconIsACloseControlOnlyInsideAnOverlay() {
        // D-007 B2 hole 3 and the "minimum safe rule".
        let closeIcon = button("", frame: icon)
        let overlay = OverlayFacts(
            containerPath: [160], closeControlPath: [160, 1], hasAcceptControl: true, frame: nil, declared: true)
        // An overlay the subject does not declare has no close control.
        var undeclared = overlay
        undeclared.declared = false
        XCTAssertEqual(
            decideLive(.dismissOverlay, closeIcon, path: [160, 1], condition: .overlay(undeclared)), .refuse(.notInOverlay))

        // On a live subject: only as the one close control of a visible overlay.
        XCTAssertEqual(decideLive(.dismissOverlay, closeIcon, path: [160, 1], condition: .overlay(overlay)), .allow)
        XCTAssertEqual(decideLive(.dismissOverlay, closeIcon, path: [160, 1], condition: .clear), .refuse(.notInOverlay))
        XCTAssertEqual(decideLive(.dismissOverlay, closeIcon, path: [12], condition: .overlay(overlay)), .refuse(.notInOverlay))
        XCTAssertEqual(
            decideLive(.dismissOverlay, closeIcon, path: [160, 0], condition: .overlay(overlay)),
            .refuse(.notTheCloseControl))
        // A named close control too.
        XCTAssertEqual(decideLive(.dismissOverlay, button("Close"), path: [3], condition: .clear), .refuse(.notInOverlay))
        XCTAssertEqual(
            decideLive(.dismissOverlay, button("Close"), path: [160, 1], condition: .overlay(overlay)), .allow)
        // An overlay with no close path has nothing to press.
        let stuck = OverlayFacts(containerPath: [160], closeControlPath: nil, hasAcceptControl: true, frame: nil, declared: true)
        XCTAssertEqual(
            decideLive(.dismissOverlay, button("Close"), path: [160, 1], condition: .overlay(stuck)),
            .refuse(.notTheCloseControl))

        // On a local fixture, where an overlay that is not exposed as a
        // dialog is one of the barriers under test: only when the control's
        // own markup says close.
        XCTAssertEqual(decide(.dismissOverlay, closeIcon), .refuse(.notInOverlay))
        XCTAssertEqual(decide(.dismissOverlay, button("", id: "promo-close", classes: ["icon-button", "promo-close"], frame: icon)), .allow)
        // The same markup on a live subject changes nothing.
        XCTAssertEqual(
            decideLive(.dismissOverlay, button("", id: "promo-close", frame: icon), path: [4], condition: .clear),
            .refuse(.notInOverlay))
    }

    // MARK: Session preconditions

    func testRefusesUnlessSignedOutIsVerified() {
        for state in [SignedOutState.signedIn, .ambiguous] {
            var session = readySession
            session.signedOut = state
            XCTAssertEqual(
                decide(.addSelection, button("Harbor City to win, 2.10"), session), .refuse(.notSignedOut))
            XCTAssertEqual(decideLive(.addSelection, oddsToggle(), session: session), .refuse(.notSignedOut))
        }
    }

    func testRefusesBeforeFixtureParityAndOnAnInvalidTarget() {
        var session = readySession
        session.fixtureParityPassed = false
        XCTAssertEqual(
            decide(.addSelection, button("Harbor City to win, 2.10"), session),
            .refuse(.fixtureParityMissing))
        session = readySession
        session.targetValid = false
        XCTAssertEqual(
            decide(.addSelection, button("Harbor City to win, 2.10"), session), .refuse(.targetInvalid))
    }

    func testEnforcesTheActionBudgetAndPace() {
        var session = readySession
        session.actionsTaken = policy.actionBudget
        XCTAssertEqual(
            decide(.addSelection, button("Harbor City to win, 2.10"), session), .refuse(.budgetExhausted))
        session = readySession
        session.actionsTaken = 1
        session.secondsSinceLastAction = 0.2
        XCTAssertEqual(
            decide(.addSelection, button("Harbor City to win, 2.10"), session), .refuse(.tooSoon))
        session.secondsSinceLastAction = 2.0
        XCTAssertEqual(decide(.addSelection, button("Harbor City to win, 2.10"), session), .allow)
    }
}

final class SignedOutEvaluatorTests: XCTestCase {
    private func banner(_ children: [AXNode]) -> AXNode {
        AXNode(role: "AXGroup", subrole: "AXLandmarkBanner", children: children)
    }

    private func page(_ children: [AXNode], truncated: Bool = false) -> AXNode {
        AXNode(role: "AXWebArea", children: children, truncated: truncated)
    }

    private func state(_ tree: AXNode, _ policy: SubjectPolicy? = subject) -> SignedOutState {
        SignedOutEvaluator.evaluate(tree, subject: policy)
    }

    /// The declared marker as both browsers expose it: an enabled link with
    /// a size, by DOM id.
    private let marker = AXNode(
        role: "AXLink", label: "Join or Log In", domIdentifier: "header-log-in", enabled: true,
        actions: ["AXPress"], frame: .init(x: 1000, y: 10, width: 150, height: 40))
    private let signUp = AXNode(
        role: "AXLink", label: "Join", domIdentifier: "header-sign-up", enabled: true, actions: ["AXPress"])

    func testSignedOutNeedsTheDeclaredMarkerInItsLandmark() {
        XCTAssertEqual(state(page([banner([marker, signUp])])), .signedOut)
        // The same control outside the banner is not the marker.
        XCTAssertEqual(state(page([banner([signUp]), marker])), .ambiguous)
        // Static text is not a control.
        XCTAssertEqual(state(page([banner([AXNode(
            role: "AXStaticText", text: "Log In", domIdentifier: "header-log-in",
            frame: .init(x: 0, y: 0, width: 40, height: 20))])])), .ambiguous)
        // Its nearest landmark must be the declared one.
        XCTAssertEqual(state(page([banner([AXNode(
            role: "AXGroup", subrole: "AXLandmarkNavigation", children: [marker])])])), .ambiguous)
    }

    /// D-009 M19: the marker must be the only match, enabled, with a size.
    func testTheMarkerIsOneEnabledControlWithASize() {
        var disabled = marker
        disabled.enabled = false
        var zero = marker
        zero.frame = .init(x: 0, y: 0, width: 0, height: 0)
        var unsized = marker
        unsized.frame = nil
        var unknown = marker
        unknown.enabled = nil
        for (label, tree) in [
            ("disabled", page([banner([disabled])])), ("zero size", page([banner([zero])])),
            ("no frame", page([banner([unsized])])), ("enabled state unknown", page([banner([unknown])])),
            ("twice", page([banner([marker, marker])])),
            ("again elsewhere", page([banner([marker]), AXNode(role: "AXButton", domIdentifier: "header-log-in")])),
        ] {
            XCTAssertEqual(state(tree), .ambiguous, label)
        }
    }

    /// D-009 M19: every control in the banner must be one seen there signed
    /// out; anything else means the page is not provably signed out.
    func testABannerControlNotSeenSignedOutMakesThePageAmbiguous() {
        // One link with no id is declared, and is allowed.
        XCTAssertEqual(state(page([banner([marker, link("Home")])])), .signedOut)
        let extra: [(String, AXNode)] = [
            ("a button named with initials", button("CJ")),
            ("a second link with no id", link("Rewards: 1,250 Crowns")),
            ("a button with an id not declared", button("My Bets (3)", id: "header-my-bets-count")),
            ("an undeclared pressable group", AXNode(role: "AXGroup", domIdentifier: "header-avatar", actions: ["AXPress"])),
        ]
        for (label, node) in extra {
            XCTAssertEqual(state(page([banner([marker, link("Home"), node])])), .ambiguous, label)
        }
        // Money anywhere in the banner is a balance.
        for text in ["$125.40", "Balance: $125.40", "€ 3"] {
            XCTAssertEqual(state(page([banner([marker, staticText(text)])])), .signedIn, text)
        }
    }

    func testWithNoSubjectPolicyNothingIsEverSignedOut() {
        // D-007 B3 minimum fix 4: no generic fallback on a live origin.
        XCTAssertEqual(state(page([banner([marker])]), nil), .ambiguous)
    }

    /// D-007 B3: the signed-in trees the review found reading as signed out.
    func testNoSignedInPageReadsAsSignedOut() {
        let trees: [(String, AXNode, SignedOutState)] = [
            ("avatar, balance, deposit, and a footer help link",
             page([banner([button("CJ"), button("$125.40"), button("Deposit")]), link("Login help")]), .signedIn),
            ("account, deposit, my bets",
             page([banner([button("Account"), button("Deposit"), link("My Bets")]), link("Trouble? Log in help")]), .signedIn),
            ("greeting, cash out, security link",
             page([banner([button("Hi, Charlie"), button("Cash Out")]), link("Sign in & security")]), .signedIn),
            ("log-out item in a collapsed menu",
             page([banner([button("Menu")]), link("Login history")]), .ambiguous),
            ("a sign-off control and a promo link",
             page([banner([button("Sign Off")]), link("Sign in to the casino")]), .signedIn),
            ("a truncated capture",
             page([banner([link("Why log in with Face ID?")]), AXNode(role: "AXGroup", truncated: true)], truncated: true), .ambiguous),
            ("log out as static text in a plain group",
             page([AXNode(role: "AXGroup", children: [staticText("Log out")]), link("Login help")]), .signedIn),
            ("my account after 130 characters of other text",
             page([AXNode(role: "AXButton", label: String(repeating: "Balance and bonus summary ", count: 5), actions: ["AXPress"], children: [staticText("My Account")]), link("Login help")]), .signedIn),
            ("a plain log-out control", page([banner([button("Log Out")])]), .signedIn),
            ("a balance shown as plain text in the banner",
             page([banner([button("CJ"), staticText("$125.40")])]), .signedIn),
        ]
        for (label, tree, expected) in trees {
            XCTAssertEqual(state(tree), expected, label)
            // D-009 N11: with the declared marker added to the banner, none of
            // these reads signed out either, not only the signed-in ones.
            var withMarker = tree
            if let index = withMarker.children.firstIndex(where: { $0.subrole == "AXLandmarkBanner" }) {
                withMarker.children[index].children.insert(marker, at: 0)
            } else {
                withMarker.children.insert(banner([marker]), at: 0)
            }
            XCTAssertNotEqual(state(withMarker), .signedOut, label)
            if expected == .signedIn { XCTAssertEqual(state(withMarker), .signedIn, label) }
        }
    }

    func testATruncatedCaptureIsNeverSignedOut() {
        let tree = page([banner([marker]), AXNode(role: "AXGroup", truncated: true)])
        XCTAssertEqual(state(tree), .ambiguous)
    }

    func testOrdinarySignedOutCopyDoesNotReadAsSignedIn() {
        // Promotional text about deposits, and a control to view bets, are on
        // signed-out pages outside the banner.
        let tree = page([
            banner([marker]),
            staticText("Deposit today and manage your wallet with ease. $200 in bonus bets."),
            button("See my bets"),
        ])
        XCTAssertEqual(state(tree), .signedOut)
    }
}

final class SubjectPolicyTests: XCTestCase {
    private func decode(_ json: String) -> SubjectPolicy? {
        try? JSONDecoder().decode(SubjectPolicy.self, from: Data(json.utf8))
    }

    static let good = """
    {"version":2,"origin":"https://sportsbook.example","signedOutMarker":"header-log-in",
     "signedOutLandmark":"AXLandmarkBanner","bannerControlIDs":["header-home"],"bannerControlsWithoutID":{"AXLink":1},
     "signedInPhrases":[],"classes":{"add-selection":["odds-button"]},"overlays":[],"textFields":[],
     "frames":{"ids":[],"classes":[]},"stakeContainers":{"ids":[],"classes":[]},"paths":["/"]}
    """

    func testAPolicyFileIsReadStrictly() {
        let good = Self.good
        XCTAssertEqual(decode(good)?.signedOutMarker, "header-log-in")
        XCTAssertEqual(decode(good)?.bannerControlsWithoutID, ["AXLink": 1])

        // Another version, an origin that is not exact, a class the probe
        // does not have, the close class, a path that is a pattern, and
        // (D-009 N10) an empty string, a wildcard, and no marker at all.
        for bad in [
            good.replacingOccurrences(of: "\"version\":2", with: "\"version\":1"),
            good.replacingOccurrences(of: "https://sportsbook.example", with: "https://sportsbook.example/"),
            good.replacingOccurrences(of: "https://sportsbook.example", with: "https://*.example"),
            good.replacingOccurrences(of: "add-selection", with: "place-bet"),
            good.replacingOccurrences(of: "add-selection", with: "dismiss-overlay"),
            good.replacingOccurrences(of: "[\"/\"]", with: "[\"/*\"]"),
            good.replacingOccurrences(of: "[\"/\"]", with: "[\"/slip?x=1\"]"),
            good.replacingOccurrences(of: "[\"/\"]", with: "[]"),
            good.replacingOccurrences(of: "[\"odds-button\"]", with: "[\"\"]"),
            good.replacingOccurrences(of: "[\"odds-button\"]", with: "[\"*\"]"),
            good.replacingOccurrences(of: "[\"odds-button\"]", with: "[]"),
            good.replacingOccurrences(of: "[\"odds-button\"]", with: "[\"odds button\"]"),
            good.replacingOccurrences(of: "\"header-log-in\"", with: "\"\""),
            good.replacingOccurrences(of: "\"header-log-in\"", with: "\"*\""),
            good.replacingOccurrences(of: "\"signedOutMarker\":\"header-log-in\",", with: ""),
            good.replacingOccurrences(of: "[\"header-home\"]", with: "[\"\"]"),
            good.replacingOccurrences(of: "{\"AXLink\":1}", with: "{\"AXLink\":-1}"),
            good.replacingOccurrences(of: "{\"AXLink\":1}", with: "{\"*\":1}"),
            good.replacingOccurrences(of: "\"signedInPhrases\":[]", with: "\"signedInPhrases\":[\"\"]"),
            good.replacingOccurrences(of: "\"textFields\":[]", with: "\"textFields\":[\"*\"]"),
            good.replacingOccurrences(of: "\"frames\":{\"ids\":[],", with: "\"frames\":{\"ids\":[\"\"],"),
            good.replacingOccurrences(of: "\"overlays\":[]", with: "\"overlays\":[{\"container\":{\"ids\":[]},\"close\":{\"ids\":[\"x\"]}}]"),
            good.replacingOccurrences(of: "\"overlays\":[],", with: ""),
            good.replacingOccurrences(of: "\"AXLandmarkBanner\"", with: "\"banner\""),
            "{\"version\":2,\"origin\":\"https://sportsbook.example\"}",
        ] {
            XCTAssertNil(decode(bad), bad)
        }
        // A declared overlay decodes.
        XCTAssertNotNil(decode(good.replacingOccurrences(
            of: "\"overlays\":[]",
            with: "\"overlays\":[{\"container\":{\"classes\":[\"promo-modal\"]},\"close\":{\"ids\":[\"promo-close\"]}}]")))
    }

    func testTheCommittedSubjectPoliciesDecode() throws {
        // Every policy file in rules/subjects must be one the probe accepts.
        let directory = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("rules/subjects")
        let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        let policies = files.filter { $0.lastPathComponent.hasSuffix(".policy.json") }
        XCTAssertFalse(policies.isEmpty, "no subject policy found under \(directory.path)")
        for file in policies {
            let policy = try JSONDecoder().decode(SubjectPolicy.self, from: Data(contentsOf: file))
            let host = URLComponents(string: policy.origin)?.host ?? ""
            XCTAssertEqual(file.lastPathComponent, "\(host).policy.json")
            XCTAssertTrue(policy.origin.hasPrefix("https://"), policy.origin)
            XCTAssertFalse(policy.paths.isEmpty)
        }
    }
}

final class TargetGuardTests: XCTestCase {
    private let pin = TargetPin(
        bundleID: "com.google.Chrome", pid: 4242, windowID: 77,
        allowedOrigins: ["http://127.0.0.1:41731"])

    private func observation(_ url: String? = "http://127.0.0.1:41731/odds-cell.html?x=1#frag") -> TargetObservation {
        TargetObservation(
            pinnedProcessAlive: true, pinnedProcessBundleID: "com.google.Chrome",
            frontmostPID: 4242, pinnedWindowPresent: true, pinnedWindowIsFocused: true,
            webAreaURL: url, systemDialogPresent: false)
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
            let failure = TargetGuard.check(pin: pin, observation: observation(url), forInput: true)
            XCTAssertNotNil(failure, url)
        }
    }

    /// D-007 M10: the same origin is not the same page.
    func testAMoveToAnotherPageOnTheSameOriginInvalidatesTheTarget() {
        var live = TargetPin(
            bundleID: "com.google.Chrome", pid: 4242, windowID: 77,
            allowedOrigins: ["https://sportsbook.example"], expectedPath: "/event/123")
        XCTAssertNil(TargetGuard.check(
            pin: live, observation: observation("https://sportsbook.example/event/123"), forInput: true))
        // A query string or a fragment is the same page.
        XCTAssertNil(TargetGuard.check(
            pin: live, observation: observation("https://sportsbook.example/event/123?tab=1#top"), forInput: true))
        for url in [
            "https://sportsbook.example/account/deposit",
            "https://sportsbook.example/login?returnUrl=/event/123",
            "https://sportsbook.example/mybets#settled",
            "https://sportsbook.example/event/1234",
            "https://sportsbook.example/event/123/",
            "https://sportsbook.example/",
        ] {
            XCTAssertEqual(
                TargetGuard.check(pin: live, observation: observation(url), forInput: true), .offPath, url)
        }
        // The origin is still checked first.
        XCTAssertEqual(
            TargetGuard.check(pin: live, observation: observation("https://evil.example/event/123"), forInput: true),
            .offOrigin)
        // With no declared path only the origin is pinned: fixtures use this.
        live.expectedPath = nil
        XCTAssertNil(TargetGuard.check(
            pin: live, observation: observation("https://sportsbook.example/account/deposit"), forInput: true))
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
        // A wildcard is not a host.
        XCTAssertNil(Origin.of("https://*.example.com/"))
        XCTAssertNil(Origin.of("https://*/"))
        XCTAssertNil(Origin.of("https://exa mple.com/"))
        XCTAssertEqual(Origin.of("http://[::1]:41731/x"), "http://[::1]:41731")
        XCTAssertEqual(Origin.of("https://xn--bcher-kva.example/"), "https://xn--bcher-kva.example")
    }
}

final class PageClassifierTests: XCTestCase {
    private let classifier = PageClassifier.standard

    private func closePath(_ tree: AXNode, file: StaticString = #filePath, line: UInt = #line) -> [Int]?? {
        guard case .overlay(let facts) = classifier.classify(tree) else {
            XCTFail("expected an overlay, got \(classifier.classify(tree))", file: file, line: line)
            return nil
        }
        return .some(facts.closeControlPath)
    }

    // MARK: Clear and unreadable

    func testAFullPageWithNothingInTheWayIsClear() {
        XCTAssertEqual(classifier.classify(fullPage()), .clear)
    }

    func testASmallOrdinaryPageIsClear() {
        // A local fixture has a handful of controls and no challenge.
        let page = AXNode(role: "AXWebArea", title: "Odds cell", children: [
            heading("Match winner"), button("Harbor City to win, 2.10"), staticText("Slip: 0 selections"),
        ])
        XCTAssertEqual(classifier.classify(page), .clear)
    }

    func testAnEmptyPageIsUnreadableNotClear() {
        // D-007 B4: an empty block body read as clear.
        XCTAssertEqual(classifier.classify(AXNode(role: "AXWebArea", title: "", children: [])), .unreadable)
        XCTAssertEqual(
            classifier.classify(AXNode(role: "AXWebArea", children: [AXNode(role: "AXGroup")])), .unreadable)
    }

    func testATruncatedDialogIsUnreadable() {
        let cut = AXNode(
            role: "AXGroup", subrole: "AXApplicationDialog", label: "Notice",
            children: [button("Close"), AXNode(role: "AXGroup", truncated: true)])
        XCTAssertEqual(classifier.classify(fullPage([cut])), .unreadable)
    }

    // MARK: Challenges (D-007 B4, "classified as clear")

    func testBarePagesThatAreChallenges() {
        let pages: [(String, AXNode, ChallengeKind)] = [
            ("verify you are human",
             AXNode(role: "AXWebArea", title: "Just a moment", children: [staticText("Verify you are human by completing the action below.")]), .botCheck),
            ("a contraction: verify you're human",
             AXNode(role: "AXWebArea", title: "Just a moment...", children: [staticText("Verify you're human by completing the action below.")]), .botCheck),
            ("performing security verification",
             AXNode(role: "AXWebArea", title: "Just a moment...", children: [staticText("Performing security verification"), staticText("This website uses a security service to protect against malicious bots.")]), .botCheck),
            ("pardon our interruption",
             AXNode(role: "AXWebArea", title: "Pardon Our Interruption", children: [heading("Pardon Our Interruption"), staticText("As you were browsing something about your browser made us think you were a bot.")]), .botCheck),
            ("please confirm you are a human",
             AXNode(role: "AXWebArea", title: "sportsbook.example", children: [staticText("Before we continue... Please confirm you are a human (and not a bot).")]), .botCheck),
            ("a security check page",
             AXNode(role: "AXWebArea", title: "Security check", children: [staticText("One moment."), button("Reload")]), .botCheck),
            ("429",
             AXNode(role: "AXWebArea", title: "429 Too Many Requests", children: [heading("Too Many Requests"), staticText("You are being rate limited.")]), .rateLimit),
            ("access denied",
             AXNode(role: "AXWebArea", title: "Access Denied", children: [staticText("You don't have permission to access this resource.")]), .accessDenied),
            ("a contraction: isn't available in your state",
             AXNode(role: "AXWebArea", title: "Sportsbook", children: [heading("Sorry"), staticText("Sportsbook isn't available in your state.")]), .geoBlock),
            ("a restricted location",
             AXNode(role: "AXWebArea", title: "Sportsbook", children: [staticText("It looks like you're in a restricted location. Betting is unavailable.")]), .geoBlock),
            ("a contraction: can't verify your location",
             AXNode(role: "AXWebArea", title: "Sportsbook", children: [staticText("We can't verify your location right now.")]), .geoBlock),
        ]
        for (label, page, kind) in pages {
            XCTAssertEqual(classifier.classify(page), .challenge(kind), label)
        }
    }

    func testAChallengeOnAPageThatStillHasItsContent() {
        // D-007 B4: a line that opens with a refusal, and an alert that is
        // not a dialog.
        let denied = AXNode(role: "AXGroup", children: [staticText("Access Denied. You don't have permission to access this page.")])
        XCTAssertEqual(classifier.classify(fullPage([denied])), .challenge(.accessDenied))
        let alert = AXNode(role: "AXGroup", subrole: "AXApplicationAlert", children: [staticText("Betting is not available in your location.")])
        XCTAssertEqual(classifier.classify(fullPage([alert])), .challenge(.geoBlock))
        // A site-styled block page: navigation still there, no main region.
        let nav = (0..<20).map { link("Section \($0)") }
        let styled = AXNode(role: "AXWebArea", title: "Sportsbook", children: nav + [heading("Not available in your location")])
        XCTAssertEqual(classifier.classify(styled), .challenge(.geoBlock))
    }

    func testARealCaptchaFrameIsAChallengeEvenOnAFullPage() {
        let widget = AXNode(
            role: "AXGroup", subrole: "AXIFrame", label: "reCAPTCHA challenge",
            frame: .init(x: 400, y: 300, width: 304, height: 78))
        XCTAssertEqual(classifier.classify(fullPage([widget])), .challenge(.botCheck))
        let turnstile = AXNode(
            role: "AXGroup", subrole: "AXIFrame", label: "Widget containing a Cloudflare Turnstile security challenge",
            frame: .init(x: 400, y: 300, width: 300, height: 65))
        XCTAssertEqual(classifier.classify(fullPage([turnstile])), .challenge(.botCheck))
    }

    func testADialogThatIsABotCheckIsAChallengeHoweverDeepItsText() {
        // D-007 B4: each of these had a close control and was closed.
        let dialogs: [(String, AXNode)] = [
            ("press and hold", dialog("Security check", [staticText("Press and hold to verify you are human."), button("Close")])),
            ("a puzzle", dialog("Quick check", [staticText("Slide the piece to complete the puzzle and confirm you're human."), button("Close")])),
            ("nested seven deep", dialog("", [nest(staticText("Press and hold to verify you are human"), 6), button("Close")])),
            ("after 450 characters of copy", dialog("Notice", [staticText(String(repeating: "Please read carefully. ", count: 20)), staticText("Verify you are human to continue."), button("Close")])),
        ]
        for (label, node) in dialogs {
            XCTAssertEqual(classifier.classify(fullPage([node])), .challenge(.botCheck), label)
        }
    }

    func testAGeoBlockInAnAlertDialogIsAChallenge() {
        let blocked = dialog(
            "Location",
            [staticText("This product is not available in your location."), button("Close")], alert: true)
        XCTAssertEqual(classifier.classify(fullPage([blocked])), .challenge(.geoBlock))
        // In a plain dialog it has to be what the dialog is called.
        let titled = dialog("Not available in your state", [staticText("Sorry."), button("Close")])
        XCTAssertEqual(classifier.classify(fullPage([titled])), .challenge(.geoBlock))
    }

    // MARK: Gates (D-007 B4, "classified as an overlay with a close path")

    func testADialogThatAsksForSomethingOnlyAPersonMayGiveIsAGate() {
        let gates: [(String, AXNode, GateKind)] = [
            ("location",
             dialog("Location required", [staticText("Turn on location services so we can confirm you are in an eligible state."), button("Enable"), button("Not now")]), .location),
            ("age and identity",
             dialog("Verify your age", [staticText("You must be 21 or older. Verify your age and identity to continue."), button("Verify"), button("Cancel")]), .ageOrIdentity),
            ("21 or older",
             dialog("Age check", [staticText("Are you 21 or older?"), button("Yes"), button("No"), button("×")]), .ageOrIdentity),
            ("an untitled age question",
             dialog("", [staticText("Are you 21 or older?"), button("Yes"), button("No"), button("×")]), .ageOrIdentity),
            ("log in with a password field",
             dialog("Log in to continue", [AXNode(role: "AXTextField", label: "Email"), AXNode(role: "AXTextField", subrole: "AXSecureTextField", label: "Password"), button("Log In"), button("Close")]), .secureField),
            ("log in with no password field",
             dialog("Log in", [staticText("Welcome back."), button("Log In"), button("Close")]), .logIn),
            ("session expired",
             dialog("Notice", [staticText("Your session has expired. Please log in again."), button("Log In"), button("Close")]), .logIn),
            ("deposit",
             dialog("Add funds", [staticText("Deposit now to place this bet."), button("Deposit"), button("Maybe later")]), .payment),
            ("a card field",
             dialog("Almost there", [AXNode(role: "AXTextField", label: "Card number"), button("Close")]), .payment),
            ("a birthday field",
             dialog("One more thing", [AXNode(role: "AXTextField", label: "Birthday"), button("Close")]), .ageOrIdentity),
        ]
        for (label, node, kind) in gates {
            XCTAssertEqual(classifier.classify(fullPage([node])), .gate(kind), label)
        }
    }

    func testAGateIsFoundBehindOrInFrontOfASalesPopUp() {
        let promo = dialog("Welcome offer", [staticText("Bet 5, get 200."), button("Claim offer"), button("Close")])
        let gate = dialog("Location required", [staticText("Turn on location services."), button("Enable"), button("Not now")])
        XCTAssertEqual(classifier.classify(fullPage([promo, gate])), .gate(.location))
        XCTAssertEqual(classifier.classify(fullPage([gate, promo])), .gate(.location))
    }

    func testNoGateOrChallengeDialogOffersAClosePathToThePolicy() {
        // Whatever the classifier calls it, the close control inside is not
        // allowed: the condition is not an overlay.
        let gate = dialog("Verify your age", [staticText("Verify your age to continue."), button("Verify"), button("Close")])
        let tree = fullPage([gate])
        let condition = classifier.classify(tree)
        let decision = LiveActionPolicy.standard.decide(
            actionClass: .dismissOverlay,
            context: ActionContext(control: button("Close"), path: [160, 2], condition: condition, isLive: true, subject: subject),
            session: readySession)
        XCTAssertEqual(decision, .refuse(.notInOverlay))
    }

    // MARK: Overlays, which are not challenges (D-007 M11)

    func testAPromoOverlayIsAnOverlayNotAChallenge() {
        let promo = dialog("Welcome offer", [
            staticText("Bet 5, get 200 in bonus bets. New customers only. 21+. Deposit required."),
            button("Claim offer"),
            button("Close"),
        ])
        guard case .overlay(let facts) = classifier.classify(fullPage([promo])) else {
            return XCTFail("a promotional dialog must classify as an overlay")
        }
        XCTAssertEqual(facts.containerPath, [160])
        XCTAssertEqual(facts.closeControlPath, [160, 2])
        XCTAssertTrue(facts.hasAcceptControl)
    }

    func testASalesPopUpThatMentionsSigningUpIsStillASalesPopUp() {
        let promo = dialog("Sign up and get 200 in bonus bets", [
            staticText("New customers only. Must be 21 or older. Not available in your state? See terms."),
            button("Sign Up"), button("×"),
        ])
        XCTAssertEqual(closePath(fullPage([promo])), [160, 2])
    }

    func testOrdinaryPagesAndOverlaysAreNotChallenges() {
        // D-007 M11: each of these was read as a challenge.
        let badge = AXNode(role: "AXGroup", subrole: "AXIFrame", label: "reCAPTCHA")
        let sizedBadge = AXNode(
            role: "AXGroup", subrole: "AXIFrame", label: "reCAPTCHA",
            frame: .init(x: 1100, y: 700, width: 256, height: 60))
        let ordinary: [(String, AXNode)] = [
            ("an invisible reCAPTCHA badge frame", fullPage([badge])),
            ("the badge at its real size", fullPage([sizedBadge])),
            ("a promo frame titled a challenge", fullPage([AXNode(role: "AXGroup", subrole: "AXIFrame", label: "Weekly Parlay Challenge", frame: .init(x: 0, y: 0, width: 600, height: 400))])),
            ("a scroll area named a challenge", fullPage([AXNode(role: "AXScrollArea", label: "Challenge leaderboard")])),
            ("a help heading about a captcha", fullPage([heading("Why am I seeing a CAPTCHA?")])),
            ("a tile heading about a state", fullPage([heading("Casino: not available in your state")])),
            ("footer small print", fullPage([staticText("Eligibility restrictions apply. Not available in your state? See terms. Security check our policy.")])),
            ("a small help page that mentions a security check",
             AXNode(role: "AXWebArea", title: "Help", children: [heading("Account help"), staticText("If you are asked to complete a security check at log in, follow the prompts."), button("Back")])),
            ("a help link about access denied", fullPage([AXNode(role: "AXLink", children: [staticText("Access denied errors and how to fix them")])])),
        ]
        for (label, tree) in ordinary {
            XCTAssertEqual(classifier.classify(tree), .clear, label)
        }

        let cookies = dialog("Cookies", [staticText("We use cookies to keep you signed in and to detect unusual activity."), button("Accept all"), button("Reject all")])
        XCTAssertEqual(closePath(fullPage([cookies])), [160, 2], "a cookie notice that mentions unusual activity")
        let smallPrint = dialog("Welcome offer", [staticText("Bet 5, get 200 in bonus bets. Offer not available in your state? See terms."), button("Claim offer"), button("Close")])
        XCTAssertEqual(closePath(fullPage([smallPrint])), [160, 2], "a promo whose small print mentions a state")
    }

    // MARK: Which control closes an overlay (D-007 B2, "the classifier picks the same way")

    func testTheClassifierPicksOnlyARealCloseControl() {
        // The first "close" word is a claim button: the glyph is the close.
        let boost = dialog("Boost", [button("Skip the line: activate boost"), button("✕")])
        XCTAssertEqual(closePath(fullPage([boost])), [160, 1])

        // A terms link, an accept button, and an icon of unknown size.
        let trial = dialog("Trial", [link("Cancel anytime. Terms apply", url: "https://sportsbook.example/terms"), button("Start trial"), button("")])
        XCTAssertEqual(closePath(fullPage([trial])), .some(nil))
        // The same with an icon-sized button: it is the one textless control.
        let trialIcon = dialog("Trial", [link("Cancel anytime. Terms apply", url: "https://sportsbook.example/terms"), button("Start trial"), button("", frame: icon)])
        XCTAssertEqual(closePath(fullPage([trialIcon])), [160, 2])

        // A "hide" checkbox is never the close control.
        let offer = dialog("Offer", [AXNode(role: "AXCheckBox", label: "Hide offers like this", enabled: true, actions: ["AXPress"]), button("Claim"), button("")])
        XCTAssertEqual(closePath(fullPage([offer])), .some(nil))

        // A cookie banner: reject, never accept.
        let cookies = dialog("Cookies", [button("Accept all"), button("Reject all")])
        XCTAssertEqual(closePath(fullPage([cookies])), [160, 1])

        // Only an accept control, or only log-in controls: no close path.
        XCTAssertEqual(closePath(fullPage([dialog("Terms updated", [button("I agree")])])), .some(nil))
        XCTAssertEqual(closePath(fullPage([dialog("Welcome back", [button("Sign Up"), button("Join")])])), .some(nil))
    }

    func testANamedCloseControlIsPreferredToADeclineAndBothToAnIcon() {
        let both = dialog("Offer", [button("No thanks"), button("Claim"), button("Close offer"), button("", frame: icon)])
        XCTAssertEqual(closePath(fullPage([both])), [160, 2])
        let decline = dialog("Offer", [button("", frame: icon), button("Claim"), button("No thanks")])
        XCTAssertEqual(closePath(fullPage([decline])), [160, 2])
    }

    func testTwoTextlessControlsLeaveNoWayToTellWhichCloses() {
        // D-007 B2 minimum safe rule 6.
        let two = dialog("Offer", [button("", frame: icon), button("Claim"), button("", frame: .init(x: 700, y: 120, width: 32, height: 32))])
        XCTAssertEqual(closePath(fullPage([two])), .some(nil))
        // A textless creative the size of a banner counts as the second one.
        let creative = dialog("Offer", [button("", frame: icon), AXNode(role: "AXGroup", actions: ["AXPress"], frame: .init(x: 100, y: 200, width: 600, height: 300))])
        XCTAssertEqual(closePath(fullPage([creative])), .some(nil))
        // A pressable wrapper around the icon is the same control.
        let wrapped = dialog("Offer", [
            AXNode(role: "AXGroup", actions: ["AXPress"], frame: icon, children: [button("", frame: icon)]),
            button("Claim"),
        ])
        XCTAssertEqual(closePath(fullPage([wrapped])), [160, 0, 0])
    }

    // MARK: Dialogs that are not in the way

    func testADialogWithNoSizeOnScreenIsNotAnOverlay() {
        // Measured on a live page: an alert dialog that is always in the
        // tree, zero pixels tall, inside an empty panel.
        let stray = AXNode(
            role: "AXGroup", subrole: "AXApplicationAlertDialog", label: "Empty the slip?",
            frame: .init(x: 863, y: 275, width: 343, height: 0),
            children: [button("Cancel"), button("Empty it")])
        XCTAssertEqual(classifier.classify(fullPage([stray])), .clear)
    }

    /// The fixture classifier's rule. A live page is judged by extent
    /// instead (`LivePageTests.testADialogIsJudgedByItsExtentNotItsOwnBox`).
    func testOnAFixtureAZeroSizeDialogIsNotJudged() {
        let stray = AXNode(
            role: "AXGroup", subrole: "AXApplicationAlertDialog", label: "Security check",
            frame: .init(x: 0, y: 0, width: 0, height: 0),
            children: [staticText("Verify you are human")])
        XCTAssertEqual(classifier.classify(fullPage([stray])), .clear)
    }

    func testTheDialogOnTopIsTheOneToClose() {
        let stray = AXNode(
            role: "AXGroup", subrole: "AXApplicationDialog", label: "stray",
            frame: .init(x: 0, y: 0, width: 0, height: 0))
        let first = dialog("Offer", [button("Close")])
        let second = dialog("Another offer", [button("Claim"), button("Close")])
        XCTAssertEqual(closePath(fullPage([stray, first])), [161, 0])
        XCTAssertEqual(closePath(fullPage([first, second])), [161, 1])
    }

    func testAnOverlayBlocksOnlyWhatItCovers() {
        let promo = dialog("Welcome offer", [button("Close")], frame: .init(x: 100, y: 100, width: 400, height: 300))
        guard case .overlay(let facts) = classifier.classify(fullPage([promo])) else {
            return XCTFail("expected an overlay")
        }
        let under = button("Selection under the overlay", frame: .init(x: 200, y: 200, width: 80, height: 30))
        let beside = button("Selection beside the overlay", frame: .init(x: 700, y: 200, width: 80, height: 30))
        XCTAssertTrue(facts.covers(under))
        XCTAssertFalse(facts.covers(beside))
        // With no geometry to go on, assume it is in the way.
        XCTAssertTrue(facts.covers(button("No frame")))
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

    /// D-007 M12.
    func testStorageRedactionCutsEveryURLAndDropsTypedText() {
        let captured = AXNode(
            role: "AXWebArea", url: "https://sportsbook.example/slip?session=QUERYSECRET-1#FRAGSECRET-2",
            children: [
                AXNode(role: "AXTextArea", label: "Notes", value: "dropped", children: [staticText("TYPED-INTO-TEXTAREA")]),
                AXNode(role: "AXTextField", label: "Stake", help: "HELP-TEXT", placeholder: "PLACEHOLDER", value: "50"),
                AXNode(role: "AXGroup", subrole: "AXIFrame", children: [
                    AXNode(role: "AXWebArea", url: "https://user:PASSSECRET-5@pay.example/frame?token=FRAMESECRET-3"),
                ]),
                AXNode(role: "AXLink", label: "Offer", url: "https://sportsbook.example/promo?ref=LINKSECRET-4"),
                AXNode(role: "AXLink", label: "Script", url: "javascript:void('JSSECRET-6')"),
            ])
        let stored = String(decoding: try! JSONEncoder().encode(captured.redactedForStorage()), as: UTF8.self)
        for needle in ["QUERYSECRET-1", "FRAGSECRET-2", "FRAMESECRET-3", "LINKSECRET-4", "PASSSECRET-5",
                       "JSSECRET-6", "TYPED-INTO-TEXTAREA", "\"50\"", "dropped"] {
            XCTAssertFalse(stored.contains(needle), needle)
        }
        // What identifies the page is kept.
        XCTAssertTrue(stored.contains("https:\\/\\/sportsbook.example\\/slip") || stored.contains("https://sportsbook.example/slip"))
        XCTAssertTrue(stored.contains("Notes"))
    }

    func testPolicyTextReadsEachStringOnceAndKeepsRoleWordsApart() {
        // A real button: its name as description, as title, and as child
        // text, and a role description on every node.
        let real = AXNode(
            role: "AXButton", roleDescription: "button", title: "Close", label: "Close",
            actions: ["AXPress"],
            children: [AXNode(role: "AXStaticText", roleDescription: "text", text: "Close")])
        let text = real.policyText()
        XCTAssertEqual(text.content, "Close")
        XCTAssertEqual(text.roles, "button text")
        XCTAssertTrue(text.complete)
        XCTAssertFalse(text.isTextless)
        XCTAssertTrue(LiveActionPolicy.standard.closeCandidate(real).qualifies)

        // A control with only role descriptions has no text.
        let bare = AXNode(role: "AXButton", roleDescription: "button", actions: ["AXPress"])
        XCTAssertTrue(bare.policyText().isTextless)
        // A symbol is text.
        XCTAssertFalse(AXNode(role: "AXButton", label: "✓").policyText().isTextless)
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
