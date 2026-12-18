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

    public init(bundleID: String, pid: Int32, windowID: UInt32, allowedOrigins: [String]) {
        self.bundleID = bundleID
        self.pid = pid
        self.windowID = windowID
        self.allowedOrigins = allowedOrigins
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
        return nil
    }
}

/// Exact-origin handling. Never a string prefix.
public enum Origin {
    /// `scheme://host[:port]` for an http or https URL, with the default port
    /// dropped and the host lowercased. Nil for anything else.
    public static func of(_ urlText: String) -> String? {
        guard let components = URLComponents(string: urlText),
              let scheme = components.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = components.host?.lowercased(), !host.isEmpty,
              components.user == nil, components.password == nil
        else { return nil }
        let defaultPort = scheme == "https" ? 443 : 80
        if let port = components.port, port != defaultPort {
            return "\(scheme)://\(host):\(port)"
        }
        return "\(scheme)://\(host)"
    }
}
