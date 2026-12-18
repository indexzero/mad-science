import Foundation

/// One meaningful node of a page, in document order.
public struct SemanticNode: Equatable, Sendable, Codable {
    public var role: String
    public var subrole: String?
    public var name: String
    public var description: String?
    public var enabled: Bool?
    public var selected: Bool?
    public var expanded: Bool?
    public var required: Bool?
    public var invalid: String?
    public var checked: String?
    public var live: String?
    /// Actions beyond the two every web node carries in both engines.
    public var actions: [String]
    /// The nearest enclosing landmark, so a node that moved between
    /// regions still shows as a difference.
    public var within: String?
    /// Used only to line nodes up across browsers. Never compared.
    public var domIdentifier: String?
}

public struct SemanticDifference: Equatable, Sendable, Codable {
    public var node: String
    public var field: String
    public var left: String
    public var right: String
}

public struct SemanticComparison: Equatable, Sendable, Codable {
    public var version: Int
    public var leftNodes: Int
    public var rightNodes: Int
    /// Unnamed generic containers folded away on each side. Reported so the
    /// folding is visible, not silent.
    public var leftGenericGroups: Int
    public var rightGenericGroups: Int
    public var differences: [SemanticDifference]
    public var onlyLeft: [String]
    public var onlyRight: [String]

    public var equivalent: Bool { differences.isEmpty && onlyLeft.isEmpty && onlyRight.isEmpty }
}

/// The narrow, versioned projection used to compare one page across
/// browsers.
///
/// What it removes, and nothing else:
/// - geometry, DOM identifiers and classes, and URLs;
/// - a generic container: an `AXGroup` with no subrole, no name, no live
///   setting, and no action of its own. Engines disagree about which block
///   elements become such groups, and a screen reader announces nothing for
///   one. Its children are kept, in order, and the number folded on each
///   side is reported;
/// - `AXShowMenu` and `AXScrollToVisible`, which both engines put on every
///   web node;
/// - the focused flag, which depends on which window was in front when the
///   capture was taken, not on the page.
///
/// It keeps every role, subrole, name, description, state, live setting,
/// remaining action, and the order of nodes. Nodes are lined up across the
/// two sides by DOM identifier where both have one and otherwise by role and
/// name, so one extra node on one side does not turn every later node into a
/// difference.
public enum SemanticProjection {
    public static let version = 3
    public static let universalActions: Set<String> = ["AXShowMenu", "AXScrollToVisible"]

    public static func isGenericContainer(_ node: AXNode) -> Bool {
        node.role == "AXGroup" && node.subrole == nil && node.name.isEmpty && node.live == nil
            && node.actions.allSatisfy { universalActions.contains($0) }
    }

    public static func flatten(_ tree: AXNode) -> (nodes: [SemanticNode], genericGroups: Int) {
        var nodes: [SemanticNode] = []
        var folded = 0
        func visit(_ node: AXNode, landmark: String?) {
            var here = landmark
            if let subrole = node.subrole, subrole.hasPrefix("AXLandmark") { here = subrole }
            if isGenericContainer(node) {
                folded += 1
            } else {
                let ownName = node.name
                nodes.append(SemanticNode(
                    role: node.role, subrole: node.subrole,
                    name: ownName.isEmpty ? (node.text ?? "") : ownName,
                    description: node.help, enabled: node.enabled, selected: node.selected,
                    expanded: node.expanded, required: node.required, invalid: node.invalid,
                    checked: node.checked, live: node.live,
                    actions: node.actions.filter { !universalActions.contains($0) }.sorted(),
                    within: landmark, domIdentifier: node.domIdentifier))
            }
            for child in node.children { visit(child, landmark: here) }
        }
        visit(tree, landmark: nil)
        return (nodes, folded)
    }

    static func key(_ node: SemanticNode) -> String {
        if let id = node.domIdentifier, !id.isEmpty { return "#\(id)" }
        return "\(node.role)|\(node.name)"
    }

    static func label(_ node: SemanticNode) -> String {
        if let id = node.domIdentifier, !id.isEmpty { return "#\(id)" }
        return "\(node.role) \"\(node.name.prefix(40))\""
    }

    public static func compare(_ left: AXNode, _ right: AXNode) -> SemanticComparison {
        let a = flatten(left)
        let b = flatten(right)
        let pairs = align(a.nodes.map(key), b.nodes.map(key))
        var differences: [SemanticDifference] = []
        var onlyLeft: [String] = []
        var onlyRight: [String] = []

        func text(_ value: Bool?) -> String { value.map { $0 ? "true" : "false" } ?? "absent" }
        for pair in pairs {
            switch pair {
            case .left(let index): onlyLeft.append(label(a.nodes[index]))
            case .right(let index): onlyRight.append(label(b.nodes[index]))
            case .both(let i, let j):
                let l = a.nodes[i]
                let r = b.nodes[j]
                func check(_ field: String, _ x: String, _ y: String) {
                    if x != y {
                        differences.append(SemanticDifference(node: label(l), field: field, left: x, right: y))
                    }
                }
                check("role", l.role, r.role)
                check("subrole", l.subrole ?? "absent", r.subrole ?? "absent")
                check("name", l.name, r.name)
                check("description", l.description ?? "absent", r.description ?? "absent")
                check("enabled", text(l.enabled), text(r.enabled))
                check("selected", text(l.selected), text(r.selected))
                check("expanded", text(l.expanded), text(r.expanded))
                check("required", text(l.required), text(r.required))
                check("invalid", l.invalid ?? "absent", r.invalid ?? "absent")
                check("checked", l.checked ?? "absent", r.checked ?? "absent")
                check("live", l.live ?? "absent", r.live ?? "absent")
                check("actions", l.actions.joined(separator: ","), r.actions.joined(separator: ","))
                check("within", l.within ?? "none", r.within ?? "none")
            }
        }
        return SemanticComparison(
            version: version, leftNodes: a.nodes.count, rightNodes: b.nodes.count,
            leftGenericGroups: a.genericGroups, rightGenericGroups: b.genericGroups,
            differences: differences, onlyLeft: onlyLeft, onlyRight: onlyRight)
    }

    enum Pair: Equatable {
        case both(Int, Int)
        case left(Int)
        case right(Int)
    }

    /// Longest common subsequence over the alignment keys.
    static func align(_ left: [String], _ right: [String]) -> [Pair] {
        let n = left.count
        let m = right.count
        var table = Array(repeating: Array(repeating: 0, count: m + 1), count: n + 1)
        if n > 0, m > 0 {
            for i in stride(from: n - 1, through: 0, by: -1) {
                for j in stride(from: m - 1, through: 0, by: -1) {
                    table[i][j] = left[i] == right[j]
                        ? table[i + 1][j + 1] + 1
                        : max(table[i + 1][j], table[i][j + 1])
                }
            }
        }
        var pairs: [Pair] = []
        var i = 0
        var j = 0
        while i < n, j < m {
            if left[i] == right[j] {
                pairs.append(.both(i, j))
                i += 1
                j += 1
            } else if table[i + 1][j] >= table[i][j + 1] {
                pairs.append(.left(i))
                i += 1
            } else {
                pairs.append(.right(j))
                j += 1
            }
        }
        while i < n { pairs.append(.left(i)); i += 1 }
        while j < m { pairs.append(.right(j)); j += 1 }
        return pairs
    }
}
