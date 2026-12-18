import Foundation

/// One node of a captured accessibility tree.
///
/// This is the raw, browser-specific record. It is kept per browser and is
/// never merged with another browser's capture.
public struct AXNode: Equatable, Sendable, Codable {
    public struct Frame: Equatable, Sendable, Codable {
        public var x: Double
        public var y: Double
        public var width: Double
        public var height: Double

        public init(x: Double, y: Double, width: Double, height: Double) {
            self.x = x
            self.y = y
            self.width = width
            self.height = height
        }

        public var center: (x: Double, y: Double) { (x + width / 2, y + height / 2) }
        public var isEmpty: Bool { width <= 0 || height <= 0 }
    }

    public var role: String
    public var subrole: String?
    public var roleDescription: String?
    /// `AXTitle`.
    public var title: String?
    /// `AXDescription`, where browsers put most accessible names.
    public var label: String?
    public var help: String?
    /// Content of static text. This is page text.
    public var text: String?
    /// `AXPlaceholderValue`.
    public var placeholder: String?
    /// A control's current value. Omitted from captures unless asked for.
    public var value: String?
    /// `AXDOMIdentifier`: the element's `id` attribute.
    public var domIdentifier: String?
    public var domClasses: [String]?
    public var enabled: Bool?
    public var focused: Bool?
    public var selected: Bool?
    public var expanded: Bool?
    public var required: Bool?
    public var invalid: String?
    /// State of a checkbox, radio button, switch, or toggle button: "0", "1",
    /// or "2" for mixed. This is state, not content, so it is always kept.
    public var checked: String?
    /// `AXARIALive`: the live-region politeness the browser exposes.
    public var live: String?
    public var actions: [String]
    /// A menu item's key equivalent, for example "cmd+R". Application menus
    /// only; never page content.
    public var shortcut: String?
    public var frame: Frame?
    public var url: String?
    public var children: [AXNode]
    /// True when a depth or node cap cut this node's children.
    public var truncated: Bool

    public init(
        role: String,
        subrole: String? = nil,
        roleDescription: String? = nil,
        title: String? = nil,
        label: String? = nil,
        help: String? = nil,
        text: String? = nil,
        placeholder: String? = nil,
        value: String? = nil,
        domIdentifier: String? = nil,
        domClasses: [String]? = nil,
        enabled: Bool? = nil,
        focused: Bool? = nil,
        selected: Bool? = nil,
        expanded: Bool? = nil,
        required: Bool? = nil,
        invalid: String? = nil,
        checked: String? = nil,
        live: String? = nil,
        actions: [String] = [],
        shortcut: String? = nil,
        frame: Frame? = nil,
        url: String? = nil,
        children: [AXNode] = [],
        truncated: Bool = false
    ) {
        self.role = role
        self.subrole = subrole
        self.roleDescription = roleDescription
        self.title = title
        self.label = label
        self.help = help
        self.text = text
        self.placeholder = placeholder
        self.value = value
        self.domIdentifier = domIdentifier
        self.domClasses = domClasses
        self.enabled = enabled
        self.focused = focused
        self.selected = selected
        self.expanded = expanded
        self.required = required
        self.invalid = invalid
        self.checked = checked
        self.live = live
        self.actions = actions
        self.shortcut = shortcut
        self.frame = frame
        self.url = url
        self.children = children
        self.truncated = truncated
    }

    // MARK: Derived facts

    public static let secureSubrole = "AXSecureTextField"
    public static let textEntryRoles: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"]
    public static let interactiveRoles: Set<String> = [
        "AXButton", "AXLink", "AXCheckBox", "AXRadioButton", "AXPopUpButton",
        "AXMenuItem", "AXMenuButton", "AXDisclosureTriangle", "AXTab",
        "AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXSlider",
    ]

    public var isSecure: Bool { subrole == Self.secureSubrole || role == Self.secureSubrole }
    public var isTextEntry: Bool { Self.textEntryRoles.contains(role) || isSecure }
    public var isInteractive: Bool { Self.interactiveRoles.contains(role) || actions.contains("AXPress") }

    /// The accessible name as the platform reports it, without descendants.
    public var name: String {
        for candidate in [label, title] {
            if let candidate, !candidate.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                return candidate
            }
        }
        return ""
    }

    /// Name, placeholder, and descendant static text, joined and bounded.
    /// Used only to decide whether an action is allowed, never stored.
    public func descriptiveText(limit: Int = 400) -> String {
        var parts: [String] = []
        var budget = limit
        collectText(into: &parts, budget: &budget, depth: 0)
        return parts.joined(separator: " ")
    }

    private func collectText(into parts: inout [String], budget: inout Int, depth: Int) {
        guard budget > 0, depth <= 6 else { return }
        for candidate in [label, title, text, placeholder, help] {
            guard let candidate else { continue }
            let trimmed = candidate.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, !parts.contains(trimmed) else { continue }
            let piece = String(trimmed.prefix(budget))
            parts.append(piece)
            budget -= piece.count
            if budget <= 0 { return }
        }
        for child in children {
            child.collectText(into: &parts, budget: &budget, depth: depth + 1)
            if budget <= 0 { return }
        }
    }

    public var nodeCount: Int { 1 + children.reduce(0) { $0 + $1.nodeCount } }

    /// Depth-first search. `path` is the child-index route from this node.
    public func first(where predicate: (AXNode) -> Bool) -> (node: AXNode, path: [Int])? {
        if predicate(self) { return (self, []) }
        for (index, child) in children.enumerated() {
            if let found = child.first(where: predicate) {
                return (found.node, [index] + found.path)
            }
        }
        return nil
    }

    public func all(where predicate: (AXNode) -> Bool) -> [(node: AXNode, path: [Int])] {
        var result: [(AXNode, [Int])] = []
        collect(predicate, path: [], into: &result)
        return result
    }

    private func collect(
        _ predicate: (AXNode) -> Bool,
        path: [Int],
        into result: inout [(AXNode, [Int])]
    ) {
        if predicate(self) { result.append((self, path)) }
        for (index, child) in children.enumerated() {
            child.collect(predicate, path: path + [index], into: &result)
        }
    }

    public func node(at path: [Int]) -> AXNode? {
        var current = self
        for index in path {
            guard current.children.indices.contains(index) else { return nil }
            current = current.children[index]
        }
        return current
    }

    /// A copy safe to keep: control values dropped, secure fields emptied,
    /// whatever was typed into a text field removed, and every URL cut to
    /// its origin and path. Static page text is kept, so the result still
    /// belongs under `var/`.
    public func redactedForStorage() -> AXNode {
        var copy = self
        copy.value = nil
        if let url = copy.url { copy.url = Self.originAndPath(url) }
        if isSecure {
            copy.text = nil
            copy.placeholder = nil
            copy.label = copy.label.map { _ in "[secure field]" }
            copy.title = copy.title.map { _ in "[secure field]" }
            copy.children = []
        } else if isTextEntry {
            // What a person typed shows up as text inside the field.
            copy.children = []
        } else {
            copy.children = children.map { $0.redactedForStorage() }
        }
        return copy
    }

    /// Scheme, host, port, and path. No user-info, query string, or fragment.
    public static func originAndPath(_ text: String) -> String? {
        guard var components = URLComponents(string: text),
              components.scheme == "http" || components.scheme == "https"
        else { return nil }
        components.query = nil
        components.fragment = nil
        components.user = nil
        components.password = nil
        return components.string
    }
}

/// The narrow, versioned projection used to compare two captures.
///
/// It drops geometry, identifiers, and URLs. It keeps role, subrole, name,
/// description, every state, the action list, and child order, because those
/// are what a keyboard or VoiceOver user experiences.
public struct ProjectedNode: Equatable, Sendable, Codable {
    public static let version = 2

    public var role: String
    public var subrole: String?
    public var name: String
    public var description: String?
    public var enabled: Bool?
    public var focused: Bool?
    public var selected: Bool?
    public var expanded: Bool?
    public var required: Bool?
    public var invalid: String?
    public var checked: String?
    public var live: String?
    public var actions: [String]
    public var children: [ProjectedNode]

    public init(_ node: AXNode) {
        role = node.role
        subrole = node.subrole
        let ownName = node.name
        name = ownName.isEmpty ? (node.text ?? "") : ownName
        description = node.help
        enabled = node.enabled
        focused = node.focused
        selected = node.selected
        expanded = node.expanded
        required = node.required
        invalid = node.invalid
        checked = node.checked
        live = node.live
        actions = node.actions.sorted()
        children = node.children.map(ProjectedNode.init)
    }
}

public struct ProjectionDifference: Equatable, Sendable, Codable {
    public var path: String
    public var field: String
    public var left: String
    public var right: String
}

public enum ProjectionDiff {
    /// Every difference between two projections. Nothing is ignored.
    public static func compare(
        _ left: ProjectedNode,
        _ right: ProjectedNode,
        path: String = "/"
    ) -> [ProjectionDifference] {
        var differences: [ProjectionDifference] = []
        func check(_ field: String, _ a: String, _ b: String) {
            if a != b {
                differences.append(ProjectionDifference(path: path, field: field, left: a, right: b))
            }
        }
        func text(_ value: Bool?) -> String { value.map { $0 ? "true" : "false" } ?? "absent" }

        check("role", left.role, right.role)
        check("subrole", left.subrole ?? "absent", right.subrole ?? "absent")
        check("name", left.name, right.name)
        check("description", left.description ?? "absent", right.description ?? "absent")
        check("enabled", text(left.enabled), text(right.enabled))
        check("focused", text(left.focused), text(right.focused))
        check("selected", text(left.selected), text(right.selected))
        check("expanded", text(left.expanded), text(right.expanded))
        check("required", text(left.required), text(right.required))
        check("invalid", left.invalid ?? "absent", right.invalid ?? "absent")
        check("checked", left.checked ?? "absent", right.checked ?? "absent")
        check("live", left.live ?? "absent", right.live ?? "absent")
        check("actions", left.actions.joined(separator: ","), right.actions.joined(separator: ","))
        check("childCount", String(left.children.count), String(right.children.count))

        for index in 0..<min(left.children.count, right.children.count) {
            let child = left.children[index]
            differences += compare(
                child, right.children[index],
                path: "\(path)\(index):\(child.role)/")
        }
        return differences
    }
}
