import Foundation

/// The exact target a live run is bound to. Nothing is ever found by name
/// across the desktop: a run names one application, one process, one window,
/// and the origins its web area may show.
public struct TargetPin: Equatable, Sendable, Codable {
    public var bundleID: String
    public var pid: Int32
    public var windowID: UInt32
    /// Exact origins, for example `http://127.0.0.1:41731`.
    public var allowedOrigins: [String]
    /// The exact pathname the action was declared for. When set, the pinned
    /// web area must still show it: a navigation inside the origin, a
    /// redirect to another page, or a switch to another tab invalidates the
    /// target just as leaving the origin does.
    public var expectedPath: String?

    public init(
        bundleID: String, pid: Int32, windowID: UInt32, allowedOrigins: [String], expectedPath: String? = nil
    ) {
        self.bundleID = bundleID
        self.pid = pid
        self.windowID = windowID
        self.allowedOrigins = allowedOrigins
        self.expectedPath = expectedPath
    }
}

/// What the probe sees immediately before it would send input.
public struct TargetObservation: Equatable, Sendable {
    public var pinnedProcessAlive: Bool
    public var pinnedProcessBundleID: String?
    public var frontmostPID: Int32?
    public var pinnedWindowPresent: Bool
    public var pinnedWindowIsFocused: Bool
    /// The URL of the pinned window's web area, or nil if there is none.
    public var webAreaURL: String?
    /// A sheet, alert, permission prompt, or other system UI is in front.
    public var systemDialogPresent: Bool

    public init(
        pinnedProcessAlive: Bool,
        pinnedProcessBundleID: String?,
        frontmostPID: Int32?,
        pinnedWindowPresent: Bool,
        pinnedWindowIsFocused: Bool,
        webAreaURL: String?,
        systemDialogPresent: Bool
    ) {
        self.pinnedProcessAlive = pinnedProcessAlive
        self.pinnedProcessBundleID = pinnedProcessBundleID
        self.frontmostPID = frontmostPID
        self.pinnedWindowPresent = pinnedWindowPresent
        self.pinnedWindowIsFocused = pinnedWindowIsFocused
        self.webAreaURL = webAreaURL
        self.systemDialogPresent = systemDialogPresent
    }
}

public enum PinFailure: String, Equatable, Sendable, Codable, CaseIterable {
    case processGone = "process-gone"
    case processReplaced = "process-replaced"
    case notFrontmost = "not-frontmost"
    case windowGone = "window-gone"
    case windowNotFocused = "window-not-focused"
    case systemDialog = "system-dialog"
    case noWebArea = "no-web-area"
    case offOrigin = "off-origin"
    case offPath = "off-path"
    /// The click point is not inside the pinned window.
    case pointOutsideWindow = "point-outside-window"
    /// Something other than the located element, or its content, is under
    /// the click point.
    case pointerNotOnTarget = "pointer-not-on-target"
}

/// The pure half of the pointer check. The CLI asks the pinned application
/// what is at the point and walks up from it; this decides.
public enum PointerCheck {
    /// How far up from the hit element the walk goes.
    public static let ancestorBound = 64

    /// - Parameters:
    ///   - window: the pinned window's frame, or nil when it cannot be read.
    ///   - hitChain: for the element at the point and each ancestor above
    ///     it, in order and at most `ancestorBound` long, whether it is the
    ///     located element. Nil when nothing was found at the point.
    public static func verdict(
        point: (x: Double, y: Double), window: AXNode.Frame?, hitChain: [Bool]?
    ) -> PinFailure? {
        guard let window, !window.isEmpty,
              point.x >= window.x, point.x < window.x + window.width,
              point.y >= window.y, point.y < window.y + window.height
        else { return .pointOutsideWindow }
        guard let hitChain, hitChain.prefix(ancestorBound).contains(true) else { return .pointerNotOnTarget }
        return nil
    }
}

/// `find` reads the element twice: in the capture and again by itself. The
/// two reads must describe the same control in the same state.
public enum SecondRead {
    public static func same(_ captured: AXNode, _ fresh: AXNode) -> Bool {
        captured.role == fresh.role && captured.domIdentifier == fresh.domIdentifier
            && captured.domClasses == fresh.domClasses && captured.name == fresh.name
            && captured.checked == fresh.checked
    }
}

public enum TargetGuard {
    /// Returns nil when the pinned target is still exactly what was pinned.
    ///
    /// - Parameter forInput: when true the target must also be frontmost and
    ///   focused, because input goes wherever focus is. Read-only observation
    ///   passes `false` and may run in the background.
    public static func check(
        pin: TargetPin,
        observation: TargetObservation,
        forInput: Bool
    ) -> PinFailure? {
        guard observation.pinnedProcessAlive else { return .processGone }
        guard observation.pinnedProcessBundleID == pin.bundleID else { return .processReplaced }
        guard observation.pinnedWindowPresent else { return .windowGone }
        if forInput {
            guard observation.frontmostPID == pin.pid else { return .notFrontmost }
            guard observation.pinnedWindowIsFocused else { return .windowNotFocused }
        }
        guard !observation.systemDialogPresent else { return .systemDialog }
        guard let text = observation.webAreaURL, let origin = Origin.of(text) else {
            return .noWebArea
        }
        guard pin.allowedOrigins.contains(origin) else { return .offOrigin }
        if let expected = pin.expectedPath {
            guard URLComponents(string: text)?.path == expected else { return .offPath }
        }
        return nil
    }
}

/// Exact-origin handling. Never a string prefix.
public enum Origin {
    /// A loopback origin with an explicit port is a local fixture. Anything
    /// else, including a URL that is not http(s), is a live subject.
    public static func isLoopbackFixture(_ urlText: String) -> Bool {
        guard let origin = of(urlText) else { return false }
        return origin.hasPrefix("http://127.0.0.1:") || origin.hasPrefix("http://localhost:")
    }

    /// `scheme://host[:port]` for an http or https URL, with the default port
    /// dropped and the host lowercased. Nil for anything else.
    public static func of(_ urlText: String) -> String? {
        guard let components = URLComponents(string: urlText),
              let scheme = components.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              // The encoded form: an international name stays in its ASCII
              // spelling, so two spellings of one host compare equal.
              let host = (components.encodedHost ?? components.host)?.lowercased(), !host.isEmpty,
              components.user == nil, components.password == nil
        else { return nil }
        // A host is letters, digits, hyphens, and dots, or a bracketed IPv6
        // address. A wildcard or any other character is not a host.
        let plain = host.range(of: #"^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.?$"#, options: .regularExpression) != nil
        let ipv6 = host.range(of: #"^\[[0-9a-f:.]+\]$"#, options: .regularExpression) != nil
        guard plain || ipv6 else { return nil }
        let defaultPort = scheme == "https" ? 443 : 80
        if let port = components.port, port != defaultPort {
            return "\(scheme)://\(host):\(port)"
        }
        return "\(scheme)://\(host)"
    }
}
