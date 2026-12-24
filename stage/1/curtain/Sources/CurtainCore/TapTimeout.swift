import Foundation

/// Timeout rule for callers that install a temporary debug tap.
/// The Curtain executable only installs a tap in release builds.
public enum TapTimeout: Sendable {
    /// 60 seconds.
    public static let debugLimit: TimeInterval = 60

    /// true only in debug when now - startedAt >= limit. The boundary is inclusive.
    public static func shouldDrop(startedAt: Date, now: Date, limit: TimeInterval, isDebug: Bool) -> Bool {
        guard isDebug else { return false }
        return now.timeIntervalSince(startedAt) >= limit
    }
}
