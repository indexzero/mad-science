import A11yProbeKit
import AppKit
import ApplicationServices
import AXorcist
import Foundation

struct CaptureOptions {
    var maxDepth = 80
    var maxNodes = 8000
    var includeValues = false
    var deadlineSeconds: TimeInterval = 25
}

struct CaptureStats {
    var nodes = 0
    var truncated = false
    var seconds: Double = 0
}

struct WindowFacts {
    let element: AXUIElement
    let windowID: UInt32?
    let webArea: AXUIElement?
    let webAreaURL: String?
    var origin: String? { webAreaURL.flatMap { Origin.of($0) } }
}

/// The only code that talks to the macOS Accessibility API.
///
/// Reads are bounded: every element has a messaging timeout, and a capture
/// stops at a depth cap, a node cap, or a deadline, whichever comes first.
@MainActor
enum AXBridge {
    static let chromiumBundlePrefixes = ["com.google.Chrome", "org.chromium.Chromium"]
    static let messagingTimeout: Float = 2.0

    /// Everything a node needs, fetched in one round trip.
    private static let nodeAttributes: [String] = [
        "AXRole", "AXSubrole", "AXRoleDescription", "AXTitle", "AXDescription", "AXHelp",
        "AXValue", "AXPlaceholderValue", "AXDOMIdentifier", "AXDOMClassList",
        "AXEnabled", "AXFocused", "AXSelected", "AXExpanded", "AXRequired", "AXInvalid",
        "AXARIALive", "AXPosition", "AXSize", "AXURL", "AXChildren",
        "AXMenuItemCmdChar", "AXMenuItemCmdModifiers",
    ]

    // MARK: Raw reads

    static func copy(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var value: CFTypeRef?
        let error = AXUIElementCopyAttributeValue(element, name as CFString, &value)
        return error == .success ? value : nil
    }

    static func string(_ element: AXUIElement, _ name: String) -> String? {
        copy(element, name) as? String
    }

    static func elements(_ value: Any?) -> [AXUIElement] {
        guard let list = value as? [AnyObject] else { return [] }
        return list.compactMap { item in
            CFGetTypeID(item) == AXUIElementGetTypeID() ? (item as! AXUIElement) : nil
        }
    }

    static func children(_ element: AXUIElement) -> [AXUIElement] {
        elements(copy(element, "AXChildren"))
    }

    static func readMany(_ element: AXUIElement, _ names: [String]) -> [String: Any] {
        var values: CFArray?
        let error = AXUIElementCopyMultipleAttributeValues(
            element, names as CFArray, AXCopyMultipleAttributeOptions(), &values)
        guard error == .success, let list = values as? [AnyObject], list.count == names.count else {
            return [:]
        }
        var result: [String: Any] = [:]
        for (name, item) in zip(names, list) {
            if item is NSNull { continue }
            if CFGetTypeID(item) == AXValueGetTypeID(),
               AXValueGetType(item as! AXValue) == .axError
            {
                continue
            }
            result[name] = item
        }
        return result
    }

    static func actionNames(_ element: AXUIElement) -> [String] {
        var names: CFArray?
        guard AXUIElementCopyActionNames(element, &names) == .success else { return [] }
        return (names as? [String]) ?? []
    }

    private static func bool(_ value: Any?) -> Bool? {
        guard let value else { return nil }
        let object = value as AnyObject
        if CFGetTypeID(object) == CFBooleanGetTypeID() {
            return CFBooleanGetValue((object as! CFBoolean))
        }
        return (value as? NSNumber)?.boolValue
    }

    private static func text(_ value: Any?) -> String? {
        guard let string = value as? String else { return nil }
        return string.isEmpty ? nil : string
    }

    private static func frame(position: Any?, size: Any?) -> AXNode.Frame? {
        guard let position, let size else { return nil }
        let positionObject = position as AnyObject
        let sizeObject = size as AnyObject
        guard CFGetTypeID(positionObject) == AXValueGetTypeID(),
              CFGetTypeID(sizeObject) == AXValueGetTypeID()
        else { return nil }
        var point = CGPoint.zero
        var extent = CGSize.zero
        guard AXValueGetValue(positionObject as! AXValue, .cgPoint, &point),
              AXValueGetValue(sizeObject as! AXValue, .cgSize, &extent)
        else { return nil }
        return AXNode.Frame(
            x: Double(point.x), y: Double(point.y),
            width: Double(extent.width), height: Double(extent.height))
    }

    /// Scheme, host, port, and path only.
    static func strippedURL(_ text: String) -> String? {
        guard var components = URLComponents(string: text),
              components.scheme == "http" || components.scheme == "https"
        else { return nil }
        components.query = nil
        components.fragment = nil
        components.user = nil
        components.password = nil
        return components.string
    }

    static func urlString(_ value: Any?) -> String? {
        if let url = value as? URL { return url.absoluteString }
        if let url = value as? NSURL { return url.absoluteString }
        return value as? String
    }

    // MARK: Applications and windows

    static func applicationElement(pid: pid_t, bundleID: String) -> AXUIElement {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, messagingTimeout)
        return app
    }

    /// Chromium builds its web accessibility tree only once an assistive
    /// client asks for it. This is the same request VoiceOver makes. Returns
    /// the name of the attribute that was accepted, if any.
    ///
    /// The set call can report an error and still take effect, so the caller
    /// judges the request by whether a web area then appears, and the raw
    /// result codes are kept for the record.
    @discardableResult
    static func requestWebAccessibility(app: AXUIElement, bundleID: String) -> String? {
        guard chromiumBundlePrefixes.contains(where: { bundleID.hasPrefix($0) }) else { return nil }
        let name = "AXEnhancedUserInterface"
        // Asking again while it is already on makes Chromium rebuild the
        // tree, and for a moment that tree has no press actions. Ask once.
        if let current = copy(app, name), CFGetTypeID(current) == CFBooleanGetTypeID(),
           CFBooleanGetValue((current as! CFBoolean))
        {
            lastAccessibilityRequestCodes = [name + ".alreadyOn": 0]
            return name
        }
        let error = AXUIElementSetAttributeValue(app, name as CFString, kCFBooleanTrue)
        lastAccessibilityRequestCodes = [name: Int(error.rawValue)]
        // Chromium switches to its complete mode about two seconds after the
        // request. A capture taken sooner sees a reduced tree.
        Thread.sleep(forTimeInterval: 2.6)
        return error == .success ? name : nil
    }

    /// Raw `AXError` codes from the most recent request, by attribute name.
    static var lastAccessibilityRequestCodes: [String: Int] = [:]

    static func menuBar(of app: AXUIElement) -> AXUIElement? {
        guard let value = copy(app, "AXMenuBar"), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return (value as! AXUIElement)
    }

    static func windows(of app: AXUIElement) -> [AXUIElement] {
        elements(copy(app, "AXWindows"))
    }

    static func windowID(_ window: AXUIElement) -> UInt32? {
        AXWindowResolver().windowID(from: Element(window)).map { UInt32($0) }
    }

    /// Breadth-first, so the document's own web area is found before any
    /// nested frame, and bounded so browser chrome cannot run it away.
    static func findWebArea(in window: AXUIElement, maxNodes: Int = 4000) -> AXUIElement? {
        var queue: [AXUIElement] = [window]
        var index = 0
        while index < queue.count, index < maxNodes {
            let element = queue[index]
            index += 1
            if string(element, "AXRole") == "AXWebArea" { return element }
            queue.append(contentsOf: children(element))
        }
        return nil
    }

    /// Counts roles breadth-first. Reads no name, title, value, or URL.
    static func roleHistogram(_ root: AXUIElement, maxNodes: Int) -> [String: Int] {
        var counts: [String: Int] = [:]
        var queue: [AXUIElement] = [root]
        var index = 0
        while index < queue.count, index < maxNodes {
            let element = queue[index]
            index += 1
            counts[string(element, "AXRole") ?? "AXUnknown", default: 0] += 1
            queue.append(contentsOf: children(element))
        }
        return counts
    }

    static func facts(for window: AXUIElement) -> WindowFacts {
        let webArea = findWebArea(in: window)
        return WindowFacts(
            element: window,
            windowID: windowID(window),
            webArea: webArea,
            webAreaURL: webArea.flatMap { urlString(copy($0, "AXURL")) })
    }

    // MARK: Capture

    static func capture(_ root: AXUIElement, options: CaptureOptions) -> (AXNode, CaptureStats) {
        var stats = CaptureStats()
        let started = Date()
        let deadline = started.addingTimeInterval(options.deadlineSeconds)
        var budget = options.maxNodes
        let node = walk(root, depth: 0, options: options, budget: &budget, deadline: deadline, stats: &stats)
        stats.seconds = Date().timeIntervalSince(started)
        return (node, stats)
    }

    private static func walk(
        _ element: AXUIElement,
        depth: Int,
        options: CaptureOptions,
        budget: inout Int,
        deadline: Date,
        stats: inout CaptureStats
    ) -> AXNode {
        budget -= 1
        stats.nodes += 1
        let attributes = readMany(element, nodeAttributes)
        var node = self.node(from: attributes, element: element, includeValues: options.includeValues)

        let childElements = elements(attributes["AXChildren"])
        guard !childElements.isEmpty else { return node }
        if depth >= options.maxDepth || node.isSecure {
            node.truncated = depth >= options.maxDepth
            stats.truncated = stats.truncated || node.truncated
            return node
        }
        for child in childElements {
            if budget <= 0 || Date() > deadline {
                node.truncated = true
                stats.truncated = true
                break
            }
            node.children.append(
                walk(child, depth: depth + 1, options: options, budget: &budget, deadline: deadline, stats: &stats))
        }
        return node
    }

    static func node(from attributes: [String: Any], element: AXUIElement, includeValues: Bool) -> AXNode {
        let role = (attributes["AXRole"] as? String) ?? "AXUnknown"
        var node = AXNode(role: role)
        node.subrole = text(attributes["AXSubrole"])
        node.roleDescription = text(attributes["AXRoleDescription"])
        node.title = text(attributes["AXTitle"])
        node.label = text(attributes["AXDescription"])
        node.help = text(attributes["AXHelp"])
        node.placeholder = text(attributes["AXPlaceholderValue"])
        node.domIdentifier = text(attributes["AXDOMIdentifier"])
        node.domClasses = attributes["AXDOMClassList"] as? [String]
        node.enabled = bool(attributes["AXEnabled"])
        node.focused = bool(attributes["AXFocused"])
        node.selected = bool(attributes["AXSelected"])
        node.expanded = bool(attributes["AXExpanded"])
        node.required = bool(attributes["AXRequired"])
        if let invalid = attributes["AXInvalid"] {
            node.invalid = (invalid as? String) ?? bool(invalid).map { $0 ? "true" : "false" }
        }
        node.live = text(attributes["AXARIALive"])
        node.frame = frame(position: attributes["AXPosition"], size: attributes["AXSize"])
        node.actions = actionNames(element)

        let value = attributes["AXValue"]
        if role == "AXStaticText" {
            node.text = text(value)
        } else if ["AXCheckBox", "AXRadioButton", "AXSwitch"].contains(role)
            || ["AXToggle", "AXSwitch", "AXToggleButton"].contains(node.subrole ?? "")
        {
            node.checked = (value as? NSNumber).map { $0.stringValue }
        } else if includeValues, !node.isSecure {
            node.value = (value as? String) ?? (value as? NSNumber).map { $0.stringValue }
        }
        if let character = attributes["AXMenuItemCmdChar"] as? String, !character.isEmpty {
            // Modifier bits: shift 1, option 2, control 4, no-command 8.
            let bits = (attributes["AXMenuItemCmdModifiers"] as? NSNumber)?.intValue ?? 0
            var parts: [String] = []
            if bits & 4 != 0 { parts.append("ctrl") }
            if bits & 2 != 0 { parts.append("opt") }
            if bits & 1 != 0 { parts.append("shift") }
            if bits & 8 == 0 { parts.append("cmd") }
            node.shortcut = (parts + [character]).joined(separator: "+")
        }
        if role == "AXWebArea" {
            node.url = urlString(attributes["AXURL"])
        } else if role == "AXLink", let raw = urlString(attributes["AXURL"]) {
            // Where a link goes, without its query string or fragment.
            node.url = strippedURL(raw)
        }
        return node
    }

    /// Follows a captured child-index path back to the live element.
    static func resolve(root: AXUIElement, path: [Int]) -> AXUIElement? {
        var current = root
        for index in path {
            let childElements = children(current)
            guard childElements.indices.contains(index) else { return nil }
            current = childElements[index]
        }
        return current
    }

    /// One node, read fresh, with no children. Used to re-check a control
    /// immediately before acting on it.
    static func snapshot(_ element: AXUIElement) -> AXNode {
        let attributes = readMany(element, nodeAttributes)
        var node = self.node(from: attributes, element: element, includeValues: false)
        // Keep one level of static text so an unlabelled control's visible
        // text is still seen by the policy.
        var budget = 40
        var stats = CaptureStats()
        var options = CaptureOptions()
        options.maxDepth = 4
        let deadline = Date().addingTimeInterval(3)
        for child in elements(attributes["AXChildren"]).prefix(12) where budget > 0 {
            node.children.append(
                walk(child, depth: 1, options: options, budget: &budget, deadline: deadline, stats: &stats))
        }
        return node
    }

    // MARK: Focus and hit testing

    static func focusedElement(app: AXUIElement) -> AXUIElement? {
        guard let value = copy(app, "AXFocusedUIElement") else { return nil }
        return CFGetTypeID(value) == AXUIElementGetTypeID() ? (value as! AXUIElement) : nil
    }

    static func focusedWindowID(app: AXUIElement) -> UInt32? {
        guard let value = copy(app, "AXFocusedWindow"),
              CFGetTypeID(value) == AXUIElementGetTypeID()
        else { return nil }
        return windowID(value as! AXUIElement)
    }

    /// The process that holds keyboard focus right now, asked of the system
    /// accessibility element so the answer is fresh on every call. A value
    /// cached by AppKit is not good enough for a guard that runs between
    /// keystrokes.
    static func frontmostPID() -> pid_t? {
        let systemWide = AXUIElementCreateSystemWide()
        if let value = copy(systemWide, "AXFocusedApplication"),
           CFGetTypeID(value) == AXUIElementGetTypeID(),
           let pid = pid(of: value as! AXUIElement)
        {
            return pid
        }
        return NSWorkspace.shared.frontmostApplication?.processIdentifier
    }

    /// True when `element` is the web area or sits inside it.
    static func isInside(_ element: AXUIElement, webArea: AXUIElement) -> Bool {
        var current: AXUIElement? = element
        for _ in 0..<80 {
            guard let node = current else { return false }
            if CFEqual(node, webArea) { return true }
            guard let parent = copy(node, "AXParent"), CFGetTypeID(parent) == AXUIElementGetTypeID() else {
                return false
            }
            current = (parent as! AXUIElement)
        }
        return false
    }

    static func hide(app: AXUIElement) {
        AXUIElementSetAttributeValue(app, "AXHidden" as CFString, kCFBooleanTrue)
    }

    static func pid(of element: AXUIElement) -> pid_t? {
        var pid: pid_t = 0
        return AXUIElementGetPid(element, &pid) == .success ? pid : nil
    }

    /// The process that owns whatever is at a screen point. A click only
    /// proceeds when this is the pinned process, so an occluding window or a
    /// system dialog never receives it.
    static func pidAtPoint(x: Double, y: Double) -> pid_t? {
        var element: AXUIElement?
        let systemWide = AXUIElementCreateSystemWide()
        guard AXUIElementCopyElementAtPosition(systemWide, Float(x), Float(y), &element) == .success,
              let element
        else { return nil }
        return pid(of: element)
    }

    static func hasSheet(_ window: AXUIElement) -> Bool {
        children(window).contains { string($0, "AXRole") == "AXSheet" }
    }

    // MARK: Actions

    static func press(_ element: AXUIElement) -> AXError {
        AXUIElementPerformAction(element, "AXPress" as CFString)
    }

    static func isSettable(_ element: AXUIElement, _ name: String) -> Bool {
        var settable: DarwinBoolean = false
        return AXUIElementIsAttributeSettable(element, name as CFString, &settable) == .success
            && settable.boolValue
    }

    /// Toggles a disclosure through its expanded state. WebKit gives a native
    /// `summary` no press action; its expanded attribute is how an assistive
    /// client opens and closes it.
    static func toggleExpanded(_ element: AXUIElement) -> AXError? {
        guard isSettable(element, "AXExpanded"), let current = copy(element, "AXExpanded") else { return nil }
        let isExpanded = CFGetTypeID(current) == CFBooleanGetTypeID() && CFBooleanGetValue((current as! CFBoolean))
        let next: CFBoolean = isExpanded ? kCFBooleanFalse : kCFBooleanTrue
        return AXUIElementSetAttributeValue(element, "AXExpanded" as CFString, next)
    }

    /// Brings the pinned application and window forward. This is the
    /// deliberate arming step; nothing else in the probe changes focus.
    static func bringForward(app: AXUIElement, window: AXUIElement, pid: pid_t) -> Bool {
        AXUIElementSetAttributeValue(app, "AXFrontmost" as CFString, kCFBooleanTrue)
        AXUIElementPerformAction(window, "AXRaise" as CFString)
        AXUIElementSetAttributeValue(window, "AXMain" as CFString, kCFBooleanTrue)
        let deadline = Date().addingTimeInterval(3)
        while Date() < deadline {
            if frontmostPID() == pid { return true }
            Thread.sleep(forTimeInterval: 0.1)
        }
        NSRunningApplication(processIdentifier: pid)?.activate(options: [])
        Thread.sleep(forTimeInterval: 0.5)
        return frontmostPID() == pid
    }
}
