import Foundation

/// Which navigations the development shell permits.
///
/// App Transport Security stays on. Plain `http` is allowed only for the
/// loopback fixture server, and arbitrary `file:` navigation is refused.
public enum NavigationPolicy {
    public enum Decision: Equatable, Sendable {
        case allow
        case cancel(reason: String)
    }

    public static let loopbackHosts: Set<String> = ["127.0.0.1", "localhost"]

    public static func decision(for url: URL?, isMainFrame: Bool) -> Decision {
        guard let url, let scheme = url.scheme?.lowercased() else {
            return .cancel(reason: "The address is not a URL.")
        }
        switch scheme {
        case "https":
            return hasHost(url) ? .allow : .cancel(reason: "The address has no host.")
        case "http":
            guard let host = url.host?.lowercased(), loopbackHosts.contains(host) else {
                return .cancel(reason: "Plain http is allowed only for the local fixture server.")
            }
            return .allow
        case "about":
            let allowed = ["about:blank", "about:srcdoc"]
            return allowed.contains(url.absoluteString.lowercased())
                ? .allow
                : .cancel(reason: "That about: page is not available.")
        case "data", "blob":
            return isMainFrame
                ? .cancel(reason: "\(scheme): pages cannot be opened from the address field.")
                : .allow
        case "file":
            return .cancel(reason: "Local files cannot be opened in the harness.")
        default:
            return .cancel(reason: "The \(scheme): scheme is not supported.")
        }
    }

    /// Turns address-field text into a URL. Text with no scheme becomes
    /// `http` for a loopback host and `https` otherwise.
    public static func normalizeAddress(_ text: String) -> URL? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !trimmed.contains(" ") else { return nil }
        if trimmed.lowercased().hasPrefix("about:") {
            return URL(string: trimmed)
        }
        let candidate: String
        if trimmed.contains("://") {
            candidate = trimmed
        } else {
            let hostPart = trimmed.split(separator: "/", maxSplits: 1).first.map(String.init) ?? trimmed
            let host = hostPart.split(separator: ":", maxSplits: 1).first.map(String.init) ?? hostPart
            let scheme = loopbackHosts.contains(host.lowercased()) ? "http" : "https"
            candidate = "\(scheme)://\(trimmed)"
        }
        guard let url = URL(string: candidate), hasHost(url) else { return nil }
        return url
    }

    private static func hasHost(_ url: URL) -> Bool {
        guard let host = url.host else { return false }
        return !host.isEmpty
    }
}
