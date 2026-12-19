import XCTest
@testable import A11yProbeKit

// D-009's inputs, run through the Kit entry point that decides whether an
// input command may send its input. Each test names the finding it closes.
// Trees are shaped like the stored captures of the live subject (roles, ids,
// classes, states, frames, counts); every name in them is invented.

private let repository = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
private let committedBytes = try! Data(contentsOf: repository.appendingPathComponent(
    "rules/subjects/sportsbook.draftkings.com.policy.json"))
private let committed = try! JSONDecoder().decode(SubjectPolicy.self, from: committedBytes)
private let liveURL = "https://sportsbook.draftkings.com/"
private let liveOrigin = "https://sportsbook.draftkings.com"
private let markerID = "standardized-header-log-in-button"
private let odds = "cb-market__button"
private let icon = AXNode.Frame(x: 600, y: 120, width: 32, height: 32)
private let box = AXNode.Frame(x: 380, y: 200, width: 400, height: 300)

private func button(_ name: String, id: String? = nil, classes: [String]? = nil, frame: AXNode.Frame? = nil) -> AXNode {
    AXNode(
        role: "AXButton", label: name.isEmpty ? nil : name, domIdentifier: id, domClasses: classes, enabled: true,
        actions: ["AXPress"], frame: frame)
}
private func link(_ name: String, id: String? = nil, url: String = "https://sportsbook.draftkings.com/x", frame: AXNode.Frame? = nil) -> AXNode {
    AXNode(role: "AXLink", label: name, domIdentifier: id, enabled: true, actions: ["AXPress"], frame: frame, url: url)
}
private func text(_ value: String) -> AXNode { AXNode(role: "AXStaticText", text: value) }
private func heading(_ value: String) -> AXNode { AXNode(role: "AXHeading", children: [text(value)]) }
private func group(
    _ children: [AXNode], id: String? = nil, classes: [String]? = nil, subrole: String? = nil, live: String? = nil
) -> AXNode {
    AXNode(role: "AXGroup", subrole: subrole, domIdentifier: id, domClasses: classes, live: live, children: children)
}
private func field(_ label: String? = nil, placeholder: String? = nil, role: String = "AXTextField",
                   classes: [String]? = ["t"], value: String? = nil, children: [AXNode] = []) -> AXNode {
    AXNode(role: role, label: label, placeholder: placeholder, value: value, domClasses: classes, enabled: true,
           children: children)
}
private func secureField() -> AXNode {
    AXNode(role: "AXTextField", subrole: "AXSecureTextField", label: "Password", enabled: true,
           frame: .init(x: 400, y: 310, width: 300, height: 40))
}
private func dialog(
    _ label: String, _ children: [AXNode], alert: Bool = false, frame: AXNode.Frame? = box,
    id: String? = nil, classes: [String]? = nil
) -> AXNode {
    AXNode(
        role: "AXGroup", subrole: alert ? "AXApplicationAlertDialog" : "AXApplicationDialog",
        label: label.isEmpty ? nil : label, domIdentifier: id, domClasses: classes, frame: frame, children: children)
}
private func frameNode(_ name: String?, _ width: Double, _ height: Double, classes: [String]? = nil) -> AXNode {
    let size = AXNode.Frame(x: 300, y: 200, width: width, height: height)
    return AXNode(role: "AXGroup", subrole: "AXIFrame", label: name, domClasses: classes, frame: size,
                  children: [AXNode(role: "AXWebArea", title: name, frame: size, url: "https://challenge.example/frame")])
}
private func toggle(_ name: String, checked: String = "0", classes: [String] = [odds, "cb-market__button--regular"],
                    frame: AXNode.Frame? = nil) -> AXNode {
    AXNode(role: "AXCheckBox", subrole: "AXToggleButton", label: name, domClasses: classes, enabled: true,
           checked: checked, actions: ["AXPress"], frame: frame)
}

/// What a real capture adds to every node in both browsers: a role
/// description, `AXExpanded` and `AXSelected` false, enabled, and the menu
/// and scroll actions.
private func realistic(_ node: AXNode) -> AXNode {
    var copy = node
    if copy.roleDescription == nil { copy.roleDescription = "group" }
    if copy.expanded == nil { copy.expanded = false }
    if copy.selected == nil { copy.selected = false }
    if copy.enabled == nil { copy.enabled = true }
    for action in ["AXShowMenu", "AXScrollToVisible"] where !copy.actions.contains(action) { copy.actions.append(action) }
    copy.children = node.children.map(realistic)
    return copy
}

private let marker = AXNode(
    role: "AXLink", label: "Member area", domIdentifier: markerID, enabled: true, actions: ["AXPress"],
    frame: .init(x: 1057, y: 151, width: 149, height: 40), url: "https://accounts.example/entry")

/// A page shaped like the live subject's signed-out home: a banner landmark
/// holding the measured header controls and the marker, a main region with
/// 120 declared odds toggles, 20 promotional ones, and the slip header, and
/// the measured zero-height alert dialog. Extras start at child 2.
private func livePage(_ extra: [AXNode] = [], marker hasMarker: Bool = true, extraBanner: [AXNode] = []) -> AXNode {
    let header = committed.bannerControlIDs.filter { $0 != markerID }.prefix(6).map { id in
        AXNode(role: "AXLink", label: "Section", domIdentifier: id, enabled: true, actions: ["AXPress"])
    }
    let banner = AXNode(
        role: "AXGroup", subrole: "AXLandmarkBanner", frame: .init(x: 22, y: 139, width: 1200, height: 64),
        children: Array(header) + [link("", frame: icon)] + (hasMarker ? [marker] : []) + extraBanner)
    var toggles: [AXNode] = []
    for index in 0..<120 {
        toggles.append(toggle(index % 2 == 0 ? "+1\(index % 90 + 10)" : "−1\(index % 90 + 10)",
                              frame: .init(x: 100 + Double(index % 6) * 120, y: 300 + Double(index / 6) * 44, width: 100, height: 36)))
    }
    for index in 0..<20 { toggles.append(toggle("+2\(index + 10)", classes: ["cc-odds-button"])) }
    let slipHeader = AXNode(
        role: "AXButton", label: "Slip", domClasses: ["sportsbook-betslip-accordion__accordion-header"],
        enabled: true, expanded: true, actions: ["AXPress"])
    // The measured stray: an alert dialog of no height whose every
    // descendant also has no height.
    let stray = AXNode(
        role: "AXGroup", subrole: "AXApplicationAlertDialog", domClasses: ["dk-betslip-confirm-clear-all__wrapper"],
        frame: .init(x: 863, y: 275, width: 343, height: 0), children: [
            AXNode(role: "AXGroup", domIdentifier: "confirm-clear-all-title", frame: .init(x: 862, y: 275, width: 1, height: 0),
                   children: [AXNode(role: "AXStaticText", text: "Empty the slip?", frame: .init(x: 862, y: 275, width: 1, height: 0))]),
            AXNode(role: "AXButton", label: "Keep", domClasses: ["dk-betslip-confirm-clear-all__cancel-button"],
                   actions: ["AXPress"], frame: .init(x: 863, y: 275, width: 169, height: 0)),
        ])
    let main = AXNode(role: "AXGroup", subrole: "AXLandmarkMain", children: toggles + [slipHeader, stray])
    return realistic(AXNode(role: "AXWebArea", title: "Sportsbook", url: liveURL, children: [banner, main] + extra))
}

private var armed: RunState {
    var state = RunState()
    state.armedAt = 1_000
    return state
}

private func seen(_ url: String = liveURL, frontmost: Bool = true, systemDialog: Bool = false) -> TargetObservation {
    TargetObservation(
        pinnedProcessAlive: true, pinnedProcessBundleID: "com.google.Chrome", frontmostPID: frontmost ? 4242 : 999,
        pinnedWindowPresent: true, pinnedWindowIsFocused: frontmost, webAreaURL: url, systemDialogPresent: systemDialog)
}

/// The facts of one command. Defaults are a ready live run.
private struct Run {
    var state: RunStateLoad = .loaded(armed)
    var subject: SubjectLookup = .loaded(committed, sha256: SubjectPolicyStore.sha256(committedBytes))
    var parity: ParityFailure?
    var observation = seen()
    var stop: String?
    var expectedPath: String? = "/"
    var openedURL = liveURL
    var origins = [liveOrigin]
    var fresh: AXNode?
    var now: Double = 2_000
}

private func authorize(
    _ command: ProbeCommand, _ actionClass: LiveActionClass?, _ tree: AXNode, _ path: [Int], _ run: Run = Run(),
    reading: PageReading? = nil
) -> Authorization {
    let control = tree.node(at: path) ?? tree
    return ActionAuthorizer.authorize(reading: reading, ActionFacts(
        command: command, actionClass: actionClass, tree: tree, path: path, control: control,
        fresh: run.fresh, openedURL: run.openedURL, expectedPath: run.expectedPath, subject: run.subject,
        parity: run.parity, state: run.state, observation: run.observation,
        pin: TargetPin(bundleID: "com.google.Chrome", pid: 4242, windowID: 77, allowedOrigins: run.origins),
        stopReason: run.stop, now: run.now))
}

private extension ActionAuthorizer {
    static func authorize(reading: PageReading?, _ facts: ActionFacts) -> Authorization {
        authorize(facts, reading: reading)
    }
}

private func path(_ tree: AXNode, _ predicate: (AXNode) -> Bool) -> [Int] {
    tree.first(where: predicate)?.path ?? [-1]
}
private func firstToggle(_ tree: AXNode) -> [Int] { path(tree) { $0.domClasses?.contains(odds) == true } }

private func liveCondition(_ tree: AXNode, _ subject: SubjectPolicy = committed) -> PageCondition {
    PageClassifier.standard.classifyLive(tree, subject: subject)
}

/// A subject that declares one promotional overlay and its close control.
private var withOverlay: SubjectPolicy {
    var subject = committed
    subject.overlays = [OverlayDeclaration(
        container: Markup(classes: ["promo-modal"]), close: Markup(ids: ["promo-close"]))]
    return subject
}

final class LivePageTests: XCTestCase {
    func testTheMeasuredPageIsClearSignedOutAndAllowsOnlyTheDeclaredToggles() {
        let page = livePage()
        XCTAssertEqual(liveCondition(page), .clear)
        XCTAssertEqual(SignedOutEvaluator.evaluate(page, subject: committed), .signedOut)
        let first = firstToggle(page)
        for command in [ProbeCommand.press, .click, .key] {
            XCTAssertNil(authorize(command, .addSelection, page, first).failure, command.rawValue)
        }
        XCTAssertNil(authorize(.tabTo, nil, page, first).failure)
        // What `judge` counts on a stored capture: under every class, only
        // the 120 declared toggles, and only for add-selection.
        let controls = page.all { $0.isInteractive || $0.isTextEntry }
        let reading = PageReading.read(page, isLive: true, subject: committed)
        for actionClass in LiveActionClass.allCases {
            let allowed = controls.filter { authorize(.press, actionClass, page, $0.path, reading: reading).allowed }
            XCTAssertEqual(allowed.count, actionClass == .addSelection ? 120 : 0, actionClass.rawValue)
            XCTAssertTrue(allowed.allSatisfy { $0.node.domClasses?.contains(odds) == true })
        }
    }

    /// D-009 B5 (C1, G5, R3): a challenge or a gate that is on the page but
    /// is not a dialog. Every one stops press, click, and tab-to, and marks
    /// the run aborted.
    func testAChallengeOrGateAnywhereOnALivePageStopsTheRun() {
        let inline: [(String, AXNode, String)] = [
            ("press-and-hold group", group([heading("Press & Hold to confirm you are a human (and not a bot).")], id: "px-captcha-modal"), "challenge:bot-check"),
            ("text and an unnamed frame", group([text("Verify you are human"), frameNode(nil, 310, 100)]), "challenge:bot-check"),
            ("a heading", group([heading("Please verify you are a human")]), "challenge:bot-check"),
            ("an alert", group([text("Verify you are human to continue.")], subrole: "AXApplicationAlert"), "challenge:bot-check"),
            ("an assertive region", group([text("Too many requests. Please slow down.")], live: "assertive"), "challenge:rate-limit"),
            ("a 429 heading", group([heading("429 Too Many Requests")]), "challenge:rate-limit"),
            ("a frame named for a person", frameNode("Human verification challenge", 310, 100), "challenge:bot-check"),
            ("a frame of any other name", frameNode("Verification challenge", 400, 400), "unexpected:undeclared-frame"),
            ("an unnamed frame", frameNode(nil, 400, 580), "unexpected:undeclared-frame"),
            ("blocked", group([text("Sorry, you have been blocked")]), "challenge:access-denied"),
            ("a state", group([heading("Sportsbook isn't available in your state")]), "challenge:geo-block"),
            ("a polite status region", group([text("We can't verify your location.")], subrole: "AXApplicationStatus", live: "polite"), "challenge:geo-block"),
            ("outside a permitted state", group([text("You are outside a permitted state. Betting is unavailable.")]), "challenge:geo-block"),
            ("a frame holding a log-in form",
             AXNode(role: "AXGroup", subrole: "AXIFrame", frame: .init(x: 300, y: 200, width: 400, height: 580), children: [
                AXNode(role: "AXWebArea", title: "Log in", url: "https://accounts.example/login", children: [
                    heading("Log in to continue"), field("Email"), secureField(), button("Log In")])]), "gate:log-in"),
            ("a group holding a log-in form", group([heading("Log in to continue"), field("Email"), secureField(), button("Log In")]), "gate:log-in"),
            ("an alert asking to log in", group([text("Please log in to continue."), button("Log In")], subrole: "AXApplicationAlert"), "gate:log-in"),
            ("an age question", group([heading("Are you 21 or older?"), button("Yes"), button("No")]), "gate:age-or-identity"),
            ("a vendor's frame", frameNode("recaptcha challenge expires in two minutes", 400, 580), "challenge:bot-check"),
            ("a line opening with a refusal", group([text("Access to this page has been denied because of automation.")]), "challenge:access-denied"),
            ("an alert about location", group([text("Betting is not available in your location.")], subrole: "AXApplicationAlert"), "challenge:geo-block"),
            ("a bare password field", secureField(), "unexpected:secure-field"),
            // Wordings only the live reading adds.
            ("a puzzle for a real person", group([text("Please solve this puzzle so we know you are a real person.")]), "challenge:bot-check"),
            ("restricted access", group([text("Your access to this site has been restricted.")]), "challenge:access-denied"),
            ("an incident number", group([text("Request unsuccessful. Incident ID 123.")]), "challenge:access-denied"),
            ("too many attempts", group([text("Slow down! Too many attempts.")]), "challenge:rate-limit"),
            ("doing that too much", group([text("You're doing that too much. Try again later.")]), "challenge:rate-limit"),
        ]
        for (label, node, expected) in inline {
            let page = livePage([node])
            XCTAssertEqual(liveCondition(page).stopName, expected, label)
            for command in [ProbeCommand.press, .click, .tabTo] {
                let result = authorize(command, command == .tabTo ? nil : .addSelection, page, firstToggle(page))
                XCTAssertEqual(result.failure, .condition(expected), "\(label), \(command.rawValue)")
                XCTAssertNotNil(result.state?.abortedReason, "\(label): the run is aborted")
            }
        }
        // Inside a link the words are a pointer to somewhere else.
        XCTAssertEqual(liveCondition(livePage([group([link("Why am I asked to verify I am human?")])])), .clear)
    }

    /// D-009 B5 item 2: content the reviewed page does not have.
    func testUnexpectedContentStopsTheRunUnderItsOwnName() {
        XCTAssertEqual(liveCondition(livePage([field("Notes")])), .unexpected(.textField))
        var declaresField = committed
        declaresField.textFields = ["notes-field"]
        XCTAssertEqual(liveCondition(livePage([field("Notes", classes: ["notes-field"])]), declaresField), .clear)
        XCTAssertEqual(liveCondition(livePage([frameNode(nil, 280, 60)])), .unexpected(.frame))
        XCTAssertEqual(liveCondition(livePage([frameNode(nil, 279, 60)])), .clear)
        var unsized = frameNode(nil, 0, 0)
        unsized.frame = nil
        XCTAssertEqual(liveCondition(livePage([unsized])), .unexpected(.frame))
        var declaresFrame = committed
        declaresFrame.frames = Markup(classes: ["video-frame"])
        XCTAssertEqual(liveCondition(livePage([frameNode(nil, 640, 360, classes: ["video-frame"])]), declaresFrame), .clear)
    }

    /// D-009 B7 (C3, G6): a dialog's extent is its own frame and its
    /// descendants', and a dialog with a field or challenge wording stops
    /// the run whatever its extent.
    func testADialogIsJudgedByItsExtentNotItsOwnBox() {
        let visibleClose = button("Close", frame: .init(x: 700, y: 210, width: 32, height: 32))
        let logIn = dialog("Welcome", [
            AXNode(role: "AXTextField", label: "Email", enabled: true, frame: .init(x: 400, y: 260, width: 300, height: 40)),
            secureField(), visibleClose])
        let human = dialog("Quick check", [
            AXNode(role: "AXStaticText", text: "Press and hold to verify you are human.", frame: .init(x: 400, y: 260, width: 300, height: 20)),
            visibleClose])
        let boxes: [AXNode.Frame?] = [nil, box, .init(x: 0, y: 0, width: 1200, height: 0),
                                      .init(x: 0, y: 0, width: 0, height: 0), .init(x: 0, y: 0, width: 23, height: 600)]
        for frame in boxes {
            var a = logIn
            a.frame = frame
            var b = human
            b.frame = frame
            XCTAssertEqual(liveCondition(livePage([a])), .gate(.secureField), "\(String(describing: frame))")
            XCTAssertEqual(liveCondition(livePage([b])), .challenge(.botCheck), "\(String(describing: frame))")
            XCTAssertNotNil(authorize(.press, .addSelection, livePage([a]), firstToggle(livePage([a]))).failure)
        }
        // A zero-height wrapper around positioned content has that extent.
        var wrapper = dialog("Offer", [button("Close", frame: .init(x: 400, y: 260, width: 300, height: 40))])
        wrapper.frame = .init(x: 0, y: 0, width: 1200, height: 0)
        XCTAssertEqual(PageClassifier.extent(of: wrapper), .init(x: 0, y: 0, width: 1200, height: 300))
        XCTAssertTrue(PageClassifier.isSized(wrapper))
        // The measured stray in livePage() has no extent and stays ignored.
        XCTAssertEqual(liveCondition(livePage()), .clear)
        // A dialog of no extent is still read for challenge wording, links
        // and all.
        let hidden = dialog("", [link("Verify you are human to continue")], frame: .init(x: 0, y: 0, width: 0, height: 0))
        XCTAssertEqual(liveCondition(livePage([hidden])), .challenge(.botCheck))
        // A dialog that reports no frame anywhere might be anywhere.
        guard case .undeclaredDialog = liveCondition(livePage([dialog("Offer", [button("Close")], frame: nil)])) else {
            return XCTFail("a dialog of unknown extent counts as sized")
        }
    }

    /// D-009 B6 (C2, G7) and M13 (O1, O2): on a live origin no dialog the
    /// policy does not declare is an overlay, whatever it says.
    func testADialogThePolicyDoesNotDeclareIsNeverAnOverlay() {
        let dialogs: [AXNode] = [
            dialog("Notice", [text("Verify you are human to continue."), button("Close")]),
            dialog("Security check", [text("Please complete the security check to continue."), frameNode(nil, 310, 100), button("Close")]),
            dialog("One more step", [text("Please solve this puzzle so we know you are a real person."), button("Close")]),
            dialog("Unusual activity detected", [text("We have noticed something odd."), button("Close")]),
            dialog("", [text("Slow down! Too many attempts. Please wait a moment and try again."), button("Close")], alert: true),
            dialog("Something went wrong", [text("Error 429"), button("Close")]),
            dialog("Access restricted", [text("Your access to this site has been restricted."), button("Close")]),
            dialog("", [text("We need to know where you're located before you can bet."), button("Check location"), button("Not now")]),
            dialog("", [text("Sorry, betting isn't offered in your area."), button("Close")], alert: true),
            dialog("Outside permitted area", [text("You appear to be outside a state where betting is allowed."), button("Close")]),
            dialog("Welcome back", [text("Log in to keep building your slip."), button("Log In"), button("Close")]),
            dialog("Welcome back", [field("Email or username"), button("Next"), button("Close")]),
            dialog("You've been signed out", [text("For your security we signed you out."), button("Log In"), button("×")]),
            dialog("Session timed out", [text("Please start again."), button("Log In"), button("Close")]),
            dialog("Create your profile", [field("First name"), field("Last name"), button("Next"), button("Close")]),
            dialog("", [text("You must be 21 or older to enter this site."), button("I'm 21 or older"), button("Exit"), button("×")]),
            dialog("Before you enter", [text("Please confirm you are of legal betting age."), button("Yes"), button("No"), button("×")]),
            dialog("Almost done", [text("We need a photo of your license."), button("Scan"), button("Close")]),
            dialog("Tell us about you", [field("Phone number"), field("Zip code"), button("Next"), button("Close")]),
            dialog("Add to your balance", [text("Choose how much to add."), button("$25"), button("$50"), button("Close")]),
            dialog("Top off", [field("How much?"), button("Next"), button("Close")]),
            dialog("Take a break?", [text("You've been playing for 60 minutes."), button("Keep playing"), button("Close")]),
            // M13: ordinary sales and cookie pop-ups, undeclared.
            dialog("Deposit $5, Get $200 in Bonus Bets", [text("New customers only."), button("Claim now"), button("Close")]),
            dialog("Faster payment options are here", [text("Details inside."), button("Close")]),
            dialog("Your privacy choices", [text("Partners use precise geolocation data."), button("Accept all"), button("Reject all"), button("×")]),
        ]
        for node in dialogs {
            let page = livePage([node])
            let condition = liveCondition(page)
            if case .overlay = condition { XCTFail("an undeclared dialog read as an overlay: \(condition)") }
            XCTAssertNotNil(condition.stopName)
            // Its close control may not be pressed, and nothing else either.
            let close = path(page) { ["Close", "×", "Not now"].contains($0.name) }
            XCTAssertNotNil(authorize(.press, .dismissOverlay, page, close).failure)
            XCTAssertNotNil(authorize(.press, .addSelection, page, firstToggle(page)).failure)
        }
        // An undeclared sales pop-up is reported by structure, refused, and
        // does not end the run.
        let promo = dialog("Weekly offer", [text("Something new."), button("Claim", id: "claim-btn"), button("Close", classes: ["x-close"])],
                           classes: ["sales-modal"])
        let page = livePage([promo])
        guard case .undeclaredDialog(let structure) = liveCondition(page) else { return XCTFail("expected undeclared-dialog") }
        XCTAssertEqual(structure.container.role, "AXGroup")
        XCTAssertEqual(structure.container.classes, ["sales-modal"])
        XCTAssertEqual(structure.controls.map(\.domID), ["claim-btn", nil])
        let result = authorize(.press, .addSelection, page, firstToggle(page))
        XCTAssertEqual(result.failure, .condition("undeclared-dialog"))
        XCTAssertNil(result.state, "an undeclared dialog does not abort the run")
        // The report holds structure only, never the dialog's text.
        let report = String(describing: liveCondition(page).report)
        XCTAssertFalse(report.contains("Weekly offer") || report.contains("Claim\"") || report.contains("Something new"))
    }

    /// D-009 M13 and M14: a declared overlay is an overlay whatever its
    /// headline says, and its declared close control is pressed by markup.
    func testADeclaredOverlayIsClosedThroughItsDeclaredControlOnly() {
        func promo(_ headline: String, close: AXNode, extra: [AXNode] = []) -> AXNode {
            dialog(headline, [heading(headline), button("Claim now")] + extra + [close], classes: ["promo-modal"])
        }
        for headline in ["Deposit $5, Get $200 in Bonus Bets", "Bet $5, Get $150 — 21+", "Happy birthday!",
                         "Now live in more states — bet from any location", "Faster payment options are here"] {
            for close in [button("Close", id: "promo-close"), button("", id: "promo-close", frame: icon),
                          button("Close", id: "promo-close", classes: ["deposit-match-modal__close"]),
                          AXNode(role: "AXGroup", label: "Close", domIdentifier: "promo-close", actions: ["AXPress"], children: [text("close")])] {
                let page = livePage([promo(headline, close: close)])
                guard case .overlay(let facts) = liveCondition(page, withOverlay) else {
                    XCTFail("\(headline): expected an overlay, got \(liveCondition(page, withOverlay))")
                    continue
                }
                XCTAssertTrue(facts.declared)
                let closePath = path(page) { $0.domIdentifier == "promo-close" }
                XCTAssertEqual(facts.closeControlPath, closePath, headline)
                var run = Run()
                run.subject = .loaded(withOverlay, sha256: "x")
                XCTAssertNil(authorize(.press, .dismissOverlay, page, closePath, run).failure, headline)
                // While it is up, nothing outside it may be acted on.
                XCTAssertEqual(authorize(.press, .addSelection, page, firstToggle(page), run).failure, .condition("overlay-present"))
                // And nothing inside it but the declared control.
                XCTAssertNotNil(authorize(.press, .dismissOverlay, page, path(page) { $0.name == "Claim now" }, run).failure)
            }
        }
        var run = Run()
        run.subject = .loaded(withOverlay, sha256: "x")
        // A declared close control that accepts or claims is no close
        // control, by content or by markup.
        for close in [button("Claim offer", id: "promo-close"), button("Close", id: "promo-close", classes: ["claim-close"]),
                      button("Accept", id: "promo-close"), link("Close", id: "promo-close")] {
            let page = livePage([promo("Offer", close: close)])
            guard case .overlay(let facts) = liveCondition(page, withOverlay) else { XCTFail("expected an overlay"); continue }
            XCTAssertNil(facts.closeControlPath)
            XCTAssertNotNil(authorize(.press, .dismissOverlay, page, path(page) { $0.domIdentifier == "promo-close" }, run).failure)
        }
        // Two controls with the declared markup: no close control.
        let twice = livePage([promo("Offer", close: button("Close", id: "promo-close"), extra: [button("Close", id: "promo-close")])])
        if case .overlay(let facts) = liveCondition(twice, withOverlay) { XCTAssertNil(facts.closeControlPath) } else { XCTFail() }
        // A declared overlay that holds a field, a frame, or challenge
        // wording is not an overlay.
        XCTAssertEqual(liveCondition(livePage([promo("Offer", close: button("Close", id: "promo-close"), extra: [field("Email")])]), withOverlay), .gate(.textField))
        XCTAssertEqual(liveCondition(livePage([promo("Offer", close: button("Close", id: "promo-close"), extra: [secureField()])]), withOverlay), .gate(.secureField))
        XCTAssertEqual(liveCondition(livePage([promo("Offer", close: button("Close", id: "promo-close"), extra: [frameNode(nil, 100, 40)])]), withOverlay), .unexpected(.frame))
        XCTAssertEqual(liveCondition(livePage([promo("Offer", close: button("Close", id: "promo-close"), extra: [text("Verify you are human")])]), withOverlay), .challenge(.botCheck))
    }

    /// D-009 M14: a modal hides the marker. A verification on the same
    /// origin and path, within ten minutes, with no arm since, lets the
    /// declared close control be pressed, and nothing else.
    func testAModalThatHidesTheMarkerMayBeClosedOnlyAfterAVerification() {
        let modal = realistic(AXNode(role: "AXWebArea", url: liveURL, children: [
            dialog("Offer", [text("Something new."), button("Claim now"), button("Close", id: "promo-close")], classes: ["promo-modal"]),
        ]))
        guard case .overlay = liveCondition(modal, withOverlay) else { return XCTFail("expected the declared overlay") }
        XCTAssertEqual(SignedOutEvaluator.evaluate(modal, subject: withOverlay), .ambiguous)
        let close = path(modal) { $0.domIdentifier == "promo-close" }
        func run(_ verification: SignedOutVerification?, armedAt: Double = 1_000) -> Run {
            var state = RunState()
            state.armedAt = armedAt
            state.verification = verification
            var run = Run()
            run.subject = .loaded(withOverlay, sha256: "x")
            run.state = .loaded(state)
            return run
        }
        let recent = SignedOutVerification(origin: liveOrigin, path: "/", at: 1_900)
        XCTAssertNil(authorize(.press, .dismissOverlay, modal, close, run(recent)).failure)
        XCTAssertNil(authorize(.click, .dismissOverlay, modal, close, run(recent)).failure)
        let notSignedOut = AuthorizationFailure.refused(.notSignedOut)
        XCTAssertEqual(authorize(.press, .dismissOverlay, modal, close, run(nil)).failure, notSignedOut, "before any verification")
        XCTAssertEqual(authorize(.press, .dismissOverlay, modal, close, run(.init(origin: liveOrigin, path: "/", at: 1_300))).failure,
                       notSignedOut, "more than ten minutes old")
        XCTAssertEqual(authorize(.press, .dismissOverlay, modal, close, run(recent, armedAt: 1_950)).failure, notSignedOut, "an arm since")
        XCTAssertEqual(authorize(.press, .dismissOverlay, modal, close, run(.init(origin: liveOrigin, path: "/mybets", at: 1_900))).failure,
                       notSignedOut, "another path")
        XCTAssertEqual(authorize(.press, .dismissOverlay, modal, close, run(.init(origin: "https://other.example", path: "/", at: 1_900))).failure,
                       notSignedOut, "another origin")
        // Only the declared close control: the claim button is refused.
        XCTAssertNotNil(authorize(.press, .dismissOverlay, modal, path(modal) { $0.name == "Claim now" }, run(recent)).failure)
        // A modal on a signed-in page is never closed.
        var signedIn = modal
        signedIn.children.append(link("Log out"))
        XCTAssertEqual(authorize(.press, .dismissOverlay, signedIn, close, run(recent)).failure, notSignedOut)
        // A signed-out reading made by an action is recorded, and arm keeps
        // nothing but the day's count.
        let page = livePage()
        let recorded = authorize(.press, .addSelection, page, firstToggle(page)).state
        XCTAssertEqual(recorded?.verification, SignedOutVerification(origin: liveOrigin, path: "/", at: 2_000))
        let rearmed = recorded!.rearmed(now: 2_100, previousFrontmostPID: nil)
        XCTAssertNil(rearmed.verification)
        XCTAssertEqual(rearmed.dailyCount(now: 2_100), 1)
    }

    /// D-009 M21 (C4) and M22: a page with neither the marker nor a declared
    /// control, an empty page, and a page with a node that could not be
    /// read, are never clear.
    func testABlockPageOrAnUnreadPartIsNeverClear() {
        let bare: [AXNode] = [
            AXNode(role: "AXWebArea", title: "sportsbook.example", children: [frameNode(nil, 1200, 800), text("Request unsuccessful. Incident ID: 123-456")]),
            AXNode(role: "AXWebArea", title: "Attention Required!", children: [heading("Sorry, you have been blocked")]),
            AXNode(role: "AXWebArea", title: "Just a moment...", children: [text("Enable JavaScript and cookies to continue")]),
            AXNode(role: "AXWebArea", title: "sportsbook.example", children: [text("Please enable JS and disable any ad blocker")]),
            AXNode(role: "AXWebArea", title: "Request Rejected", children: [text("The requested URL was rejected. Please consult with your administrator.")]),
            AXNode(role: "AXWebArea", title: "Blocked", children: [text("Your request has been blocked.")]),
            AXNode(role: "AXWebArea", title: "Forbidden", children: [heading("Forbidden")]),
            AXNode(role: "AXWebArea", title: "Sportsbook", children: [text("We're sorry, this service is not available in your jurisdiction.")]),
            AXNode(role: "AXWebArea", title: "Sportsbook", children: [text("Sports betting is not offered where you are.")]),
            AXNode(role: "AXWebArea", title: "sportsbook.example", children: [text("Our systems have detected unusual traffic from your computer network.")]),
            AXNode(role: "AXWebArea", title: "Slow down", children: [text("You're doing that too much. Try again later.")]),
            AXNode(role: "AXWebArea", title: "", children: [AXNode(role: "AXGroup", children: [AXNode(role: "AXImage"), AXNode(role: "AXGroup")])]),
            AXNode(role: "AXWebArea", title: "Sportsbook", children: [heading("Something happened"), text("Please come back soon.")]),
            AXNode(role: "AXWebArea", children: []),
        ]
        for tree in bare {
            let condition = liveCondition(tree)
            XCTAssertNotEqual(condition, .clear, tree.title ?? "")
            XCTAssertNotNil(condition.stopName, tree.title ?? "")
        }
        // M22: a node the capture could not read, or whose children it could
        // not read, makes the page unreadable.
        var unknown = livePage()
        unknown.children.append(AXNode(role: "AXUnknown"))
        XCTAssertEqual(liveCondition(unknown), .unreadable)
        var cut = livePage()
        cut.children[1].children[3].truncated = true
        XCTAssertEqual(liveCondition(cut), .unreadable)
        XCTAssertEqual(authorize(.press, .addSelection, cut, firstToggle(cut)).failure, .condition("unreadable"))
    }
}

final class LiveDecisionTests: XCTestCase {
    private let policy = LiveActionPolicy.standard
    private let ready = LiveSession(signedOut: .signedOut, fixtureParityPassed: true, targetValid: true, actionsTaken: 0, secondsSinceLastAction: nil)

    private func live(_ actionClass: LiveActionClass, _ control: AXNode, subject: SubjectPolicy, ancestors: [AXNode] = []) -> PolicyDecision {
        policy.decide(actionClass: actionClass, context: ActionContext(
            control: control, path: [1, 0], condition: .clear, isLive: true, subject: subject, ancestors: ancestors), session: ready)
    }

    private var widest: SubjectPolicy {
        var subject = committed
        subject.classes = Dictionary(uniqueKeysWithValues: LiveActionClass.allCases.filter { $0 != .dismissOverlay }.map { ($0.rawValue, ["t"]) })
        subject.stakeContainers = Markup(classes: ["slip-stake"])
        return subject
    }

    /// D-009 M20 (D1): both browsers report an expanded and a selected
    /// state on every node, so the role identifies a section or a tab.
    func testSectionAndTabAreIdentifiedByRoleOnNodesShapedLikeTheCaptures() {
        let candidates: [(AXNode, toggleSection: Bool, switchTab: Bool)] = [
            (AXNode(role: "AXButton", label: "Featured", domClasses: ["t"], actions: ["AXPress"]), true, false),
            (AXNode(role: "AXDisclosureTriangle", label: "More markets", domClasses: ["t"], actions: ["AXPress"]), true, false),
            (AXNode(role: "AXGroup", label: "Picks", domClasses: ["t"], actions: ["AXPress"]), false, false),
            (AXNode(role: "AXImage", label: "Boost of the day", domClasses: ["t"], actions: ["AXPress"]), false, false),
            (AXNode(role: "AXStaticText", text: "More", domClasses: ["t"], actions: ["AXPress"]), false, false),
            (AXNode(role: "AXPopUpButton", label: "Odds format", domClasses: ["t"], actions: ["AXPress"]), false, false),
            (AXNode(role: "AXRadioButton", subrole: "AXTabButton", label: "Parlay", domClasses: ["t"], checked: "0", actions: ["AXPress"]), false, true),
            (AXNode(role: "AXTab", label: "Singles", domClasses: ["t"], actions: ["AXPress"]), false, true),
        ]
        for (node, section, tab) in candidates {
            let shaped = realistic(node)
            XCTAssertEqual(live(.toggleSection, shaped, subject: widest) == .allow, section, "\(node.role) toggle-section")
            XCTAssertEqual(live(.switchTab, shaped, subject: widest) == .allow, tab, "\(node.role) switch-tab")
        }
    }

    /// D-009 M18 (G9, G10) and the staged key rule: no key to a text field
    /// or under enter-stake on a live origin; a fixture keeps Return.
    func testNoKeyGoesToATextFieldOrUnderEnterStakeOnALiveSubject() {
        let stake = field("Stake", classes: ["t"])
        let slip = group([stake], classes: ["slip-stake"])
        let page = livePage([slip])
        var declaresField = widest
        declaresField.textFields = ["t"]
        var run = Run()
        run.subject = .loaded(declaresField, sha256: "x")
        let stakePath = path(page) { $0.label == "Stake" }
        XCTAssertNil(authorize(.type, nil, page, stakePath, run).failure)
        for actionClass in LiveActionClass.allCases {
            XCTAssertEqual(authorize(.key, actionClass, page, stakePath, run).failure, .refused(.keyOnTextField), actionClass.rawValue)
        }
        XCTAssertEqual(authorize(.key, .enterStake, page, firstToggle(page), run).failure, .refused(.keyOnTextField))
        // The committed policy declares no stake at all.
        XCTAssertNotNil(authorize(.type, nil, page, stakePath).failure)
        // On a local fixture a form may be submitted with Return.
        let fixture = AXNode(role: "AXWebArea", children: [heading("Slip"), field("Stake", classes: nil)])
        var local = Run()
        local.openedURL = "http://127.0.0.1:41731/stake-error.html"
        local.origins = [local.openedURL]
        local.observation = seen(local.openedURL)
        local.expectedPath = nil
        local.state = .missing
        XCTAssertNil(authorize(.key, .enterStake, fixture, [1], local).failure)
    }

    /// D-009 M18 (D4): type never appends, and a limit, a maximum, a daily
    /// cap, or a search is not a stake field anywhere.
    func testStakeEntryNeedsAnEmptyStakeFieldInADeclaredContainer() {
        var local = Run()
        local.openedURL = "http://127.0.0.1:41731/stake-field.html"
        local.origins = [local.openedURL]
        local.observation = seen(local.openedURL)
        local.expectedPath = nil
        for (label, node) in [("value", field("Stake", value: "500")),
                              ("typed text", field("Stake", children: [text("500")]))] {
            let page = AXNode(role: "AXWebArea", children: [heading("Slip"), node])
            XCTAssertEqual(authorize(.type, nil, page, [1], local).failure, .refused(.fieldNotEmpty), label)
        }
        let placeholderOnly = AXNode(role: "AXWebArea", children: [heading("Slip"), field("Stake", placeholder: "0.00", children: [text("0.00")])])
        XCTAssertNil(authorize(.type, nil, placeholderOnly, [1], local).failure)
        for name in ["Stake limit", "Max stake per day", "Daily wager limit", "Find a market or stake", "Search by stake", "Maximum stake"] {
            XCTAssertEqual(policy.decide(actionClass: .enterStake, control: field(name), session: ready), .refuse(.notAStakeField), name)
            XCTAssertNotEqual(live(.enterStake, realistic(field(name)), subject: widest), .allow, name)
        }
        XCTAssertEqual(policy.decide(actionClass: .enterStake, control: AXNode(
            role: "AXTextField", subrole: "AXSearchField", label: "Search by stake", enabled: true), session: ready), .refuse(.wrongRoleForClass))
        // On a live subject a stake field sits in a declared container.
        let stake = realistic(field("Stake"))
        XCTAssertEqual(live(.enterStake, stake, subject: widest), .refuse(.notInStakeContainer))
        XCTAssertEqual(live(.enterStake, stake, subject: widest, ancestors: [group([], classes: ["slip-stake"])]), .allow)
    }

    /// D-009 M14: the decision checks the declared close control itself,
    /// whatever the classifier handed it.
    func testADeclaredCloseControlMustBeOneByRole() {
        let facts = OverlayFacts(containerPath: [2], closeControlPath: [2, 1], hasAcceptControl: false, frame: box, declared: true)
        for control in [link("Close"), AXNode(role: "AXCheckBox", label: "Close", enabled: true, actions: ["AXPress"]),
                        AXNode(role: "AXButton", label: "Close", enabled: false, actions: ["AXPress"]),
                        AXNode(role: "AXGroup", label: "Close")] {
            let decision = policy.decide(actionClass: .dismissOverlay, context: ActionContext(
                control: control, path: [2, 1], condition: .overlay(facts), isLive: true, subject: committed), session: ready)
            XCTAssertNotEqual(decision, .allow, control.role)
        }
        let close = button("Close")
        XCTAssertEqual(policy.decide(actionClass: .dismissOverlay, context: ActionContext(
            control: close, path: [2, 1], condition: .overlay(facts), isLive: true, subject: committed), session: ready), .allow)
    }

    /// D-009 N6 (D3): on a live origin a control inside a link is refused.
    func testALiveControlInsideALinkIsRefused() {
        let inLink = AXNode(role: "AXLink", label: "Join to bet", actions: ["AXPress"], url: "https://sportsbook.draftkings.com/signup",
                            children: [toggle("+105")])
        let page = livePage([inLink])
        XCTAssertEqual(authorize(.press, .addSelection, page, path(page) { $0.label == "+105" }).failure, .refused(.insideLink))
        // D3's other two: a container named or marked as a refused control.
        for container in [AXNode(role: "AXGroup", label: "Log in to place bet", actions: ["AXPress"], children: [toggle("+106")]),
                          AXNode(role: "AXGroup", domClasses: ["place-bet-button"], actions: ["AXPress"], children: [toggle("+106")])] {
            let wrapped = livePage([container])
            XCTAssertEqual(authorize(.press, .addSelection, wrapped, path(wrapped) { $0.label == "+106" }).failure,
                           .refused(.insideRefusedControl))
        }
    }

    /// D-009 N6 (D2): names the lists did not hold. A second line behind
    /// positive identification.
    func testTheNamesN6ListsAreRefusedUnderEveryClass() {
        for name in ["Quick Bet", "Bet Again", "Rebet", "Bet Max", "Log on", "Sign on", "Use passkey", "Create profile",
                     "Grab offer", "Add $50", "+$50", "Venmo", "Scan ID", "I'm over 21", "21+", "Find me", "Face ID",
                     "Promo code", "Text me a code", "Phone number", "Zip code", "Passport", "Take a selfie", "Quick add $25",
                     // D-009 D2.
                     "Finalize", "Complete", "Proceed", "Finish", "Go", "Done", "Next", "Book it", "Send it", "Start",
                     "Begin", "I'm in", "Spin", "Reload", "ACH", "Wire", "Play+", "Detect", "Share", "While using the app"] {
            for actionClass in LiveActionClass.allCases {
                XCTAssertNotEqual(policy.decide(actionClass: actionClass, control: button(name), session: ready), .allow,
                                  "\(name) under \(actionClass.rawValue)")
            }
            XCTAssertEqual(policy.decide(actionClass: .toggleSection, control: button(name), session: ready), .refuse(.refusedControl), name)
        }
        // A total is not an age.
        XCTAssertEqual(policy.decide(actionClass: .addSelection, control: button("Over 21.5, −110"), session: ready), .allow)
    }

    /// D-009 N7: the committed file declares what "add one selection,
    /// capture the slip, remove it" needs, and nothing more.
    func testTheCommittedPolicyDeclaresOnlyTheOddsToggles() {
        XCTAssertEqual(committed.classes, ["add-selection": [odds], "remove-selection": [odds]])
        XCTAssertTrue(committed.overlays.isEmpty)
        // Measured on 2026-12-19: the slip that holds a selection shows its
        // stake field, so the page does not read as clear for the removal
        // unless that one field is declared. The owner approved declaring it.
        // It is declared as present only: with no stake container, nothing
        // may be typed into it.
        XCTAssertEqual(committed.textFields, ["betslip-wager-box__input"])
        XCTAssertTrue(committed.frames.isEmpty && committed.stakeContainers.isEmpty)
        XCTAssertEqual(committed.paths, ["/"])
        XCTAssertEqual(committed.bannerControlsWithoutID, ["AXLink": 1])
        XCTAssertTrue(committed.bannerControlIDs.allSatisfy { $0.hasPrefix("standardized-header-") })
        let page = livePage()
        let promo = path(page) { $0.domClasses?.contains("cc-odds-button") == true }
        XCTAssertEqual(authorize(.press, .addSelection, page, promo).failure, .refused(.classNotDeclared))
        let header = path(page) { $0.domClasses?.contains("sportsbook-betslip-accordion__accordion-header") == true }
        XCTAssertEqual(authorize(.press, .toggleSection, page, header).failure, .refused(.classNotDeclared))
    }
}

final class LiveCommandPathTests: XCTestCase {
    /// D-009 G1: the baseline through the entry point.
    func testTheBaselineOnTheLiveSubject() {
        let page = livePage()
        let first = firstToggle(page)
        XCTAssertEqual(authorize(.press, .removeSelection, page, first).failure, .refused(.notIdentified))
        XCTAssertEqual(authorize(.press, nil, page, first).failure, .refused(.noActionClass))
        XCTAssertEqual(authorize(.press, .switchTab, page, first).failure, .refused(.classNotDeclared))
        let markerPath = path(page) { $0.domIdentifier == markerID }
        for actionClass in LiveActionClass.allCases {
            XCTAssertNotNil(authorize(.press, actionClass, page, markerPath).failure, actionClass.rawValue)
        }
        let placeBet = livePage([button("Place Bet"), button("Log in to place bet")])
        for actionClass in LiveActionClass.allCases {
            for name in ["Place Bet", "Log in to place bet"] {
                for command in [ProbeCommand.press, .click, .key] {
                    XCTAssertNotNil(authorize(command, actionClass, placeBet, path(placeBet) { $0.name == name }).failure)
                }
            }
        }
        // A press on a pressed toggle removes it.
        var pressed = page
        pressed.children[1].children[0].checked = "1"
        XCTAssertNil(authorize(.press, .removeSelection, pressed, first).failure)
        // No marker: not provably signed out, for tab-to as for a press.
        let unmarked = livePage(marker: false)
        XCTAssertEqual(liveCondition(unmarked), .clear)
        XCTAssertEqual(authorize(.tabTo, nil, unmarked, first).failure, .refused(.notSignedOut))
        XCTAssertEqual(authorize(.press, .addSelection, unmarked, first).failure, .refused(.notSignedOut))
        // Every live result names the policy file by its hash.
        XCTAssertEqual(authorize(.press, .addSelection, page, first).subjectSHA256, SubjectPolicyStore.sha256(committedBytes))
    }

    /// D-009 M15 (G9): only the reviewed file at its fixed place, for an
    /// origin on the allowlist.
    func testOnlyTheReviewedPolicyForAnAllowlistedOriginIsUsed() throws {
        let allowlist = try Data(contentsOf: repository.appendingPathComponent("rules/allowlist.json"))
        let loaded = SubjectPolicyStore.lookup(origin: liveOrigin, allowlist: allowlist, policyFile: committedBytes)
        XCTAssertEqual(loaded.policy, committed)
        XCTAssertEqual(loaded.sha256, SubjectPolicyStore.sha256(committedBytes))
        XCTAssertNil(SubjectPolicyStore.lookup(origin: "https://other.example", allowlist: allowlist, policyFile: committedBytes).policy)
        XCTAssertNil(SubjectPolicyStore.lookup(origin: liveOrigin, allowlist: Data("{\"origins\":[]}".utf8), policyFile: committedBytes).policy)
        XCTAssertNil(SubjectPolicyStore.lookup(origin: liveOrigin, allowlist: nil, policyFile: committedBytes).policy)
        XCTAssertNil(SubjectPolicyStore.lookup(origin: liveOrigin, allowlist: allowlist, policyFile: nil).policy)
        // The wide file D-009 passed with --subject-policy does not decode.
        let wide = #"{"version":1,"origin":"https://sportsbook.draftkings.com","signedOutNames":["Sportsbook home"],"classes":{"add-selection":["btn"]},"paths":["/","/mybets"]}"#
        XCTAssertNil(SubjectPolicyStore.lookup(origin: liveOrigin, allowlist: allowlist, policyFile: Data(wide.utf8)).policy)
        let elsewhere = String(decoding: committedBytes, as: UTF8.self).replacingOccurrences(of: liveOrigin, with: "https://other.example")
        XCTAssertNil(SubjectPolicyStore.lookup(origin: liveOrigin, allowlist: allowlist, policyFile: Data(elsewhere.utf8)).policy)
        // With no policy nothing is allowed.
        var run = Run()
        run.subject = .unavailable("none")
        let page = livePage()
        XCTAssertEqual(authorize(.press, .addSelection, page, firstToggle(page), run).failure, .refused(.noSubjectPolicy))
        // The root is the directory holding rules/allowlist.json, found by
        // walking up; the policy, the state, the STOP file, and the parity
        // record are all under it.
        let root = URL(fileURLWithPath: "/repo")
        let found = ProbeLocations.findRoot(
            from: URL(fileURLWithPath: "/repo/var/DerivedData-d010/Build/Products/Debug"),
            fileExists: { $0 == "/repo/rules/allowlist.json" })
        XCTAssertEqual(found?.path, root.path)
        XCTAssertNil(ProbeLocations.findRoot(from: URL(fileURLWithPath: "/elsewhere/bin"), fileExists: { _ in false }))
        let locations = ProbeLocations(root: root)
        XCTAssertEqual(locations.subjectPolicy(host: "sportsbook.draftkings.com").path, "/repo/rules/subjects/sportsbook.draftkings.com.policy.json")
        XCTAssertEqual(locations.stopFile.path, "/repo/var/probe-state/STOP")
        XCTAssertEqual(locations.parity(browser: "chrome").path, "/repo/var/matrix/chrome/parity.json")
        XCTAssertNil(locations.file("../x"))
        XCTAssertNil(locations.file("/etc/passwd"))
    }

    /// D-009 M16 (G12): one state per origin, fail closed, the same checks
    /// for tab-to, and a per-day cap.
    func testTheRunStateFailsClosed() {
        let page = livePage()
        let first = firstToggle(page)
        func with(_ state: RunStateLoad) -> Run {
            var run = Run()
            run.state = state
            return run
        }
        for command in [ProbeCommand.press, .tabTo] {
            let actionClass: LiveActionClass? = command == .tabTo ? nil : .addSelection
            XCTAssertEqual(authorize(command, actionClass, page, first, with(.missing)).failure,
                           .state("no run state for this origin: arm first"), command.rawValue)
            XCTAssertEqual(authorize(command, actionClass, page, first, with(RunState.load(Data("{ not json".utf8)))).failure,
                           .state("the run state does not parse"), command.rawValue)
            var spent = armed
            spent.actionsTaken = 12
            XCTAssertEqual(authorize(command, actionClass, page, first, with(.loaded(spent))).failure, .refused(.budgetExhausted))
            var aborted = armed
            aborted.abortedReason = "the page changed"
            XCTAssertEqual(authorize(command, actionClass, page, first, with(.loaded(aborted))).failure,
                           .stopped("an earlier action aborted this run: the page changed"))
            var stop = Run()
            stop.stop = "a STOP file is present"
            XCTAssertEqual(authorize(command, actionClass, page, first, stop).failure, .stopped("a STOP file is present"))
            var daily = armed
            daily.dailyActions[RunState.dayKey(2_000)] = 60
            XCTAssertEqual(authorize(command, actionClass, page, first, with(.loaded(daily))).failure, .refused(.dailyCapReached))
            var recent = armed
            recent.lastActionAt = 1_999.5
            XCTAssertEqual(authorize(command, actionClass, page, first, with(.loaded(recent))).failure, .refused(.tooSoon))
            // An allowed command is recorded before its input is sent.
            let allowed = authorize(command, actionClass, page, first)
            XCTAssertEqual(allowed.state?.actionsTaken, 1, command.rawValue)
            XCTAssertEqual(allowed.state?.dailyCount(now: 2_000), 1)
        }
        // One state file per origin, never per process or directory.
        let locations = ProbeLocations(root: URL(fileURLWithPath: "/repo"))
        XCTAssertEqual(locations.liveState(origin: liveOrigin).path,
                       "/repo/var/probe-state/live-https___sportsbook.draftkings.com.json")
        XCTAssertEqual(RunState.load(nil), .missing)
        // A fixture's missing state starts fresh.
        var local = Run()
        local.openedURL = "http://127.0.0.1:41731/odds-cell.html"
        local.origins = [local.openedURL]
        local.observation = seen(local.openedURL)
        local.expectedPath = nil
        local.state = .missing
        let fixture = AXNode(role: "AXWebArea", children: [heading("Match"), button("Harbor City to win, 2.10", id: "odds-home")])
        XCTAssertNil(authorize(.press, .addSelection, fixture, [1], local).failure)
    }

    /// D-009 M17 (G2, F0): the probe reads the record the matrix writes.
    func testParityEvidenceIsTheMatrixRecordAndItsReport() throws {
        let directory = repository.appendingPathComponent("probe/Tests/Fixtures/parity")
        let parity = try Data(contentsOf: directory.appendingPathComponent("parity.json"))
        let completed = ISO8601DateFormatter()
        completed.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let now = completed.date(from: "2026-12-18T22:39:08.267Z")!.addingTimeInterval(3600)
        func read(_ relative: String) -> Data? { try? Data(contentsOf: repository.appendingPathComponent(relative)) }
        func exists(_ relative: String) -> Bool { FileManager.default.fileExists(atPath: repository.appendingPathComponent(relative).path) }
        func check(_ data: Data?, bundle: String = "com.google.Chrome", at time: Date = now, reader: ((String) -> Data?)? = nil) -> ParityFailure? {
            ParityCheck.evaluate(parity: data, bundleID: bundle, now: time, read: reader ?? read, fileExists: exists)
        }
        XCTAssertNil(check(parity))

        func edited(_ change: (inout [String: Any]) -> Void) -> Data {
            var object = try! JSONSerialization.jsonObject(with: parity) as! [String: Any]
            change(&object)
            return try! JSONSerialization.data(withJSONObject: object)
        }
        XCTAssertEqual(check(nil), .missing)
        XCTAssertEqual(check(Data("{".utf8)), .unreadable)
        XCTAssertEqual(check(parity, bundle: "com.example.Shell"), .unsupportedBrowser)
        XCTAssertEqual(check(parity, bundle: "com.apple.Safari"), .bundle)
        XCTAssertEqual(check(edited { $0["version"] = 1 }), .version)
        XCTAssertEqual(check(edited { $0["variant"] = "barrier" }), .variant)
        XCTAssertEqual(check(edited { $0["passed"] = false }), .notPassed)
        XCTAssertEqual(check(edited { $0["completedAt"] = "2026-12-18T22:39:08Z" }), .time)
        XCTAssertEqual(check(parity, at: now.addingTimeInterval(-7200)), .future)
        XCTAssertEqual(check(parity, at: now.addingTimeInterval(24 * 3600)), .stale)
        XCTAssertEqual(check(edited { $0["channels"] = ["ax-press", "ax-press", "ax-press", "ax-press"] }), .channels)
        XCTAssertEqual(check(edited { $0["channels"] = ["ax-press", "pointer", "keyboard-space"] }), .channels)
        XCTAssertEqual(check(edited { $0["fixtures"] = ["fixture-odds-cell"] }), .fixtures)
        XCTAssertEqual(check(edited { $0["report"] = "../report.json" }), .reportPath)
        XCTAssertEqual(check(edited { $0["report"] = "/etc/report.json" }), .reportPath)
        XCTAssertEqual(check(edited { $0["report"] = "probe/Tests/Fixtures/parity/none.json" }), .reportMissing)
        XCTAssertEqual(check(edited { $0["reportSHA256"] = String(repeating: "0", count: 64) }), .reportHash)
        // A report whose content does not say a full passing run, with its
        // hash recomputed so only the content is wrong.
        let reportPath = "probe/Tests/Fixtures/parity/report.json"
        let report = read(reportPath)!
        let changes: [(inout [String: Any]) -> Void] = [
            { $0["fullRun"] = false }, { $0["passed"] = false },
            { var rows = $0["rows"] as! [[String: Any]]; rows[0]["pass"] = false; $0["rows"] = rows },
        ]
        for change in changes {
            var object = try JSONSerialization.jsonObject(with: report) as! [String: Any]
            change(&object)
            let body = try JSONSerialization.data(withJSONObject: object)
            let record = edited { $0["reportSHA256"] = SubjectPolicyStore.sha256(body) }
            XCTAssertEqual(check(record, reader: { $0 == reportPath ? body : read($0) }), .reportContent)
        }
        // The hand-written files D-009 passed are all refused.
        for file in [#"{"bundleID":"com.google.Chrome","variant":"native","passed":true,"completedAt":"2026-12-18T22:39:08Z"}"#,
                     #"{"bundleID":"com.google.Chrome","variant":"barrier","passed":true,"completedAt":"2026-12-18T22:39:08.267Z"}"#,
                     #"{"bundleID":"com.google.Chrome","passed":true,"completedAt":"2099-01-01T00:00:00.000Z"}"#] {
            XCTAssertNotNil(check(Data(file.utf8)))
        }
        // The fixtures required are the live-class rules with a native page.
        let rules = read("rules/fixtures.rules.json")!
        let required = ParityCheck.requiredFixtures(rules: rules, variant: "native", fileExists: exists)!
        XCTAssertTrue(required.contains("fixture-odds-cell"))
        XCTAssertFalse(required.contains("fixture-stake-error-field"), "enter-stake is not a matrix fixture")
        // Without the evidence nothing is allowed.
        var run = Run()
        run.parity = .stale
        let page = livePage()
        XCTAssertEqual(authorize(.press, .addSelection, page, firstToggle(page), run).failure, .refused(.fixtureParityMissing))
        XCTAssertEqual(authorize(.tabTo, nil, page, firstToggle(page), run).failure, .refused(.fixtureParityMissing))
    }

    /// D-009 N9 (G3, G11) and rule 22: the pin is the one origin the session
    /// opened on, a live press needs the browser in front, and the page
    /// must be the declared one.
    func testTheTargetIsTheOpenedOriginAndTheDeclaredPage() {
        let page = livePage()
        let first = firstToggle(page)
        var run = Run()
        run.observation = seen(frontmost: false)
        XCTAssertEqual(authorize(.press, .addSelection, page, first, run).failure, .pin(.notFrontmost))
        run = Run()
        run.observation = seen(systemDialog: true)
        XCTAssertEqual(authorize(.press, .addSelection, page, first, run).failure, .pin(.systemDialog))
        for (expected, shown, failure) in [
            (nil, liveURL, PinFailure.offPath), ("/mybets", "https://sportsbook.draftkings.com/mybets", .offPath),
            ("/", "https://sportsbook.draftkings.com/leagues/football", .offPath),
            ("/", "https://accounts.example/", .offOrigin),
        ] as [(String?, String, PinFailure)] {
            run = Run()
            run.expectedPath = expected
            run.observation = seen(shown)
            XCTAssertEqual(authorize(.press, .addSelection, page, first, run).failure, .pin(failure), shown)
        }
        // A session opened on a fixture does not become a live one when the
        // window shows the live origin, whatever --origin listed.
        let fixture = AXNode(role: "AXWebArea", children: [heading("Match"), button("Harbor City to win, 2.10", id: "odds-home")])
        run = Run()
        run.openedURL = "http://127.0.0.1:41731/odds-cell.html"
        run.origins = ["http://127.0.0.1:41731", liveOrigin]
        run.expectedPath = nil
        run.observation = seen(liveURL)
        XCTAssertEqual(authorize(.click, .addSelection, fixture, [1], run).failure, .pin(.offOrigin))
        // A fixture press may run in the background.
        run.observation = seen("http://127.0.0.1:41731/odds-cell.html", frontmost: false)
        XCTAssertNil(authorize(.press, .addSelection, fixture, [1], run).failure)
    }

    /// D-009 N9: find's second read compares the name and the pressed state.
    func testTheSecondReadMustDescribeTheSameControlInTheSameState() {
        let page = livePage()
        let first = firstToggle(page)
        var run = Run()
        var fresh = page.node(at: first)!
        run.fresh = fresh
        XCTAssertNil(authorize(.press, .addSelection, page, first, run).failure)
        fresh.checked = "1"
        run.fresh = fresh
        XCTAssertEqual(authorize(.press, .addSelection, page, first, run).failure, .target("the element changed between capture and action"))
        fresh = page.node(at: first)!
        fresh.label = "Log In"
        run.fresh = fresh
        XCTAssertNotNil(authorize(.press, .addSelection, page, first, run).failure)
    }

    /// D-009 B8: the pure half of the pointer check. The CLI asks the
    /// pinned application what is at the point and walks up from it.
    func testThePointerMustLandOnTheTargetInsideThePinnedWindow() {
        let window = AXNode.Frame(x: 0, y: 0, width: 1280, height: 800)
        let center = (x: 150.0, y: 318.0)
        XCTAssertNil(PointerCheck.verdict(point: center, window: window, hitChain: [true]))
        // The hit is inside the target: the target is an ancestor.
        XCTAssertNil(PointerCheck.verdict(point: center, window: window, hitChain: [false, false, true]))
        // A cookie bar's accept button over the toggle: the walk up from
        // the hit never meets the target.
        XCTAssertEqual(PointerCheck.verdict(point: center, window: window, hitChain: [false, false, false]), .pointerNotOnTarget)
        XCTAssertEqual(PointerCheck.verdict(point: center, window: window, hitChain: nil), .pointerNotOnTarget)
        XCTAssertEqual(PointerCheck.verdict(point: center, window: window, hitChain: Array(repeating: false, count: 64) + [true]),
                       .pointerNotOnTarget, "the walk is bounded")
        // Outside the pinned window, or no window frame.
        XCTAssertEqual(PointerCheck.verdict(point: (x: 1400, y: 318), window: window, hitChain: [true]), .pointOutsideWindow)
        XCTAssertEqual(PointerCheck.verdict(point: (x: 150, y: 800), window: window, hitChain: [true]), .pointOutsideWindow)
        XCTAssertEqual(PointerCheck.verdict(point: center, window: nil, hitChain: [true]), .pointOutsideWindow)
    }

    /// Decision 7 (D-009 B5 item 4, N8): what each live action must show.
    func testEachLiveActionHasAnEffectThatIsChecked() {
        let page = livePage()
        let toggleNode = page.node(at: firstToggle(page))!
        func expectation(_ command: ProbeCommand, _ actionClass: LiveActionClass?, _ control: AXNode = toggleNode,
                         condition: PageCondition = .clear, tree: AXNode = page) -> EffectExpectation? {
            EffectCheck.expectation(command: command, actionClass: actionClass, control: control, tree: tree,
                                    condition: condition, subject: withOverlay, typed: "1")
        }
        XCTAssertEqual(expectation(.press, .addSelection), .pressed)
        XCTAssertEqual(expectation(.key, .removeSelection), .notPressed)
        XCTAssertEqual(expectation(.click, .toggleSection), .expandedChanged(from: false))
        XCTAssertEqual(expectation(.press, .switchTab), .chosen)
        XCTAssertEqual(expectation(.type, .enterStake), .holds("1"))
        XCTAssertNil(expectation(.tabTo, nil))
        var pressedNode = toggleNode
        pressedNode.checked = "1"
        XCTAssertTrue(EffectCheck.satisfied(.pressed, control: pressedNode, page: nil, samePage: true))
        XCTAssertFalse(EffectCheck.satisfied(.pressed, control: toggleNode, page: nil, samePage: true))
        XCTAssertFalse(EffectCheck.satisfied(.pressed, control: pressedNode, page: nil, samePage: false))
        XCTAssertFalse(EffectCheck.satisfied(.pressed, control: nil, page: nil, samePage: true))
        XCTAssertTrue(EffectCheck.satisfied(.notPressed, control: toggleNode, page: nil, samePage: true))
        var open = toggleNode
        open.expanded = true
        XCTAssertTrue(EffectCheck.satisfied(.expandedChanged(from: false), control: open, page: nil, samePage: true))
        XCTAssertFalse(EffectCheck.satisfied(.expandedChanged(from: false), control: toggleNode, page: nil, samePage: true))
        var field = AXNode(role: "AXTextField", value: "1")
        XCTAssertTrue(EffectCheck.satisfied(.holds("1"), control: field, page: nil, samePage: true))
        field.value = "51"
        XCTAssertFalse(EffectCheck.satisfied(.holds("1"), control: field, page: nil, samePage: true))
        // Dismiss, by press, click, or key: the declared overlay is gone.
        let promo = dialog("Offer", [button("Claim now"), button("Close", id: "promo-close")], classes: ["promo-modal"])
        let withPromo = livePage([promo])
        let condition = liveCondition(withPromo, withOverlay)
        for command in [ProbeCommand.press, .click, .key] {
            let gone = expectation(command, .dismissOverlay, condition: condition, tree: withPromo)
            XCTAssertEqual(gone, .overlayGone(container: Markup(classes: ["promo-modal"]), path: [2]))
            XCTAssertTrue(EffectCheck.satisfied(gone!, control: nil, page: livePage(), samePage: true))
            XCTAssertFalse(EffectCheck.satisfied(gone!, control: nil, page: withPromo, samePage: true))
            XCTAssertFalse(EffectCheck.satisfied(gone!, control: nil, page: livePage(), samePage: false))
        }
    }

    /// D-009 M23 and M19: what `observe` may keep from a live page.
    func testObserveKeepsNothingButASignedOutPageWithoutValues() {
        XCTAssertNotNil(CaptureStorage.refusal(isLive: true, includeValues: true, storing: false, signedOut: nil))
        XCTAssertNotNil(CaptureStorage.refusal(isLive: true, includeValues: false, storing: false, signedOut: .signedIn))
        XCTAssertNotNil(CaptureStorage.refusal(isLive: true, includeValues: false, storing: true, signedOut: .ambiguous))
        XCTAssertNil(CaptureStorage.refusal(isLive: true, includeValues: false, storing: true, signedOut: .signedOut))
        XCTAssertNil(CaptureStorage.refusal(isLive: true, includeValues: false, storing: false, signedOut: .ambiguous))
        XCTAssertNil(CaptureStorage.refusal(isLive: false, includeValues: true, storing: true, signedOut: .ambiguous))
    }
}

final class CloseControlNamingTests: XCTestCase {
    private let policy = LiveActionPolicy.standard

    /// D-009 M14 (O3): the same word twice in two cases is one word, and
    /// the lead word may come back in the tail.
    func testACloseControlNamedTwiceIsStillAClose() {
        let doubled = AXNode(role: "AXGroup", label: "Close", actions: ["AXPress"], children: [text("close")])
        XCTAssertTrue(policy.closeCandidate(doubled).qualifies)
        XCTAssertEqual(doubled.policyText().content, "Close")
        let iconText = AXNode(role: "AXButton", label: "Close dialog", enabled: true, actions: ["AXPress"],
                              children: [AXNode(role: "AXImage", label: "Close icon")])
        XCTAssertTrue(policy.closeCandidate(iconText).qualifies)
    }

    /// D-009 N8 (O4, O6): the innermost of a wrapper and its button, and a
    /// letter X only on an icon.
    func testTheFixtureClassifierPrefersTheInnermostCloseAndNeverTheDraw() {
        let classifier = PageClassifier.standard
        let rows = (0..<160).map { button("Selection \($0), 2.\($0 % 90 + 10)") }
        func closePath(_ dialogNode: AXNode) -> [Int]? {
            guard case .overlay(let facts) = classifier.classify(AXNode(role: "AXWebArea", children: rows + [dialogNode])) else { return [-1] }
            return facts.closeControlPath
        }
        let wrapped = dialog("Offer", [text("Something new."),
                                       AXNode(role: "AXGroup", domClasses: ["modal-header"], actions: ["AXPress"], children: [button("Close")]),
                                       AXNode(role: "AXGroup", domClasses: ["modal-body"], actions: ["AXPress"], children: [button("Claim offer")])])
        XCTAssertEqual(closePath(wrapped), [160, 1, 0])
        let market = dialog("Boosted match", [button("1"), button("X"), button("2"), button("Add to slip"), button("Close")])
        XCTAssertEqual(closePath(market), [160, 4])
        let chip = dialog("Slip", [button("×", frame: icon), button("Close")])
        XCTAssertEqual(closePath(chip), [160, 0], "a listed glyph is still a close glyph")
    }
}
