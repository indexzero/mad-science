import XCTest
@testable import A11yProbeKit

final class SemanticProjectionTests: XCTestCase {
    private let universal = ["AXShowMenu", "AXScrollToVisible"]

    private func button(_ name: String, id: String, expanded: Bool? = nil, press: Bool = true) -> AXNode {
        AXNode(
            role: "AXButton", label: name, domIdentifier: id, expanded: expanded,
            actions: (press ? ["AXPress"] : []) + universal)
    }

    private func text(_ value: String) -> AXNode {
        AXNode(role: "AXStaticText", text: value, actions: universal)
    }

    private func group(_ children: [AXNode], subrole: String? = nil) -> AXNode {
        AXNode(role: "AXGroup", subrole: subrole, actions: universal, children: children)
    }

    func testAnExtraGenericContainerOnOneSideIsFoldedAndCounted() {
        // Chrome wraps each section in a group; Safari does not.
        let safari = AXNode(role: "AXWebArea", children: [
            group([text("Match winner"), button("Home win, 2.10", id: "odds-home")], subrole: "AXLandmarkMain"),
        ])
        let chrome = AXNode(role: "AXWebArea", children: [
            group([group([text("Match winner")]), group([button("Home win, 2.10", id: "odds-home")])],
                  subrole: "AXLandmarkMain"),
        ])
        let comparison = SemanticProjection.compare(safari, chrome)
        XCTAssertTrue(comparison.equivalent, "\(comparison.differences) \(comparison.onlyLeft) \(comparison.onlyRight)")
        XCTAssertEqual(comparison.leftGenericGroups, 0)
        XCTAssertEqual(comparison.rightGenericGroups, 2)
    }

    func testANamedOrPressableOrLiveGroupIsNeverFolded() {
        let named = AXNode(role: "AXGroup", label: "Play slip", actions: universal)
        let pressable = AXNode(role: "AXGroup", actions: ["AXPress"] + universal)
        let live = AXNode(role: "AXGroup", live: "polite", actions: universal)
        let dialog = AXNode(role: "AXGroup", subrole: "AXApplicationDialog", actions: universal)
        for node in [named, pressable, live, dialog] {
            XCTAssertFalse(SemanticProjection.isGenericContainer(node))
        }
        XCTAssertTrue(SemanticProjection.isGenericContainer(group([])))
    }

    func testRoleNameStateAndActionDifferencesAreAllReported() {
        let left = AXNode(role: "AXWebArea", children: [button("Markets", id: "toggle", expanded: false)])
        var changed = AXNode(role: "AXDisclosureTriangle", subrole: "AXSummary", label: "More markets",
                             domIdentifier: "toggle", expanded: true, actions: universal)
        changed.live = "polite"
        let right = AXNode(role: "AXWebArea", children: [changed])
        let fields = Set(SemanticProjection.compare(left, right).differences.map(\.field))
        XCTAssertEqual(fields, ["role", "subrole", "name", "expanded", "actions", "live"])
    }

    func testGeometryIdentifiersAndFocusAreNotDifferences() {
        var left = button("Save", id: "a")
        left.frame = .init(x: 0, y: 0, width: 10, height: 10)
        left.focused = false
        var right = button("Save", id: "a")
        right.frame = .init(x: 500, y: 900, width: 80, height: 40)
        right.focused = true
        right.domClasses = ["x"]
        XCTAssertTrue(SemanticProjection.compare(left, right).equivalent)
    }

    func testOneExtraNodeDoesNotCascadeIntoLaterNodes() {
        let left = AXNode(role: "AXWebArea", children: [
            text("One"), button("A", id: "a"), button("B", id: "b"), button("C", id: "c"),
        ])
        let right = AXNode(role: "AXWebArea", children: [
            text("One"), AXNode(role: "AXListMarker", actions: universal),
            button("A", id: "a"), button("B", id: "b"), button("C", id: "c"),
        ])
        let comparison = SemanticProjection.compare(left, right)
        XCTAssertTrue(comparison.differences.isEmpty)
        XCTAssertTrue(comparison.onlyLeft.isEmpty)
        XCTAssertEqual(comparison.onlyRight.count, 1)
        XCTAssertFalse(comparison.equivalent)
    }

    func testANodeThatMovedToAnotherLandmarkIsADifference() {
        let left = AXNode(role: "AXWebArea", children: [
            group([button("Close", id: "x")], subrole: "AXLandmarkMain"),
        ])
        let right = AXNode(role: "AXWebArea", children: [
            group([button("Close", id: "x")], subrole: "AXLandmarkNavigation"),
        ])
        let comparison = SemanticProjection.compare(left, right)
        XCTAssertTrue(comparison.differences.contains { $0.field == "within" })
    }

    func testAlignmentPairsByIdentifierEvenWhenRoleAndNameDiffer() {
        let left = AXNode(role: "AXWebArea", children: [button("Markets", id: "t")])
        let right = AXNode(role: "AXWebArea", children: [
            AXNode(role: "AXDisclosureTriangle", label: "More", domIdentifier: "t", actions: universal),
        ])
        let comparison = SemanticProjection.compare(left, right)
        XCTAssertTrue(comparison.onlyLeft.isEmpty && comparison.onlyRight.isEmpty)
        XCTAssertFalse(comparison.differences.isEmpty)
    }
}
