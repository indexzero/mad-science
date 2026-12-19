import CryptoKit
import Foundation

// MARK: Run state

/// A signed-out reading made before an action, kept so that a modal overlay
/// that hides the marker can still be closed through its declared control.
public struct SignedOutVerification: Codable, Equatable, Sendable {
    public var origin: String
    public var path: String
    public var at: Double

    public init(origin: String, path: String, at: Double) {
        self.origin = origin
        self.path = path
        self.at = at
    }
}

/// What one armed run has done. Each probe invocation is one process, so it
/// lives in a file. On a live origin that file has one fixed place, keyed by
/// origin; `arm` resets everything in it but the per-day count.
public struct RunState: Codable, Equatable, Sendable {
    public var actionsTaken = 0
    public var lastActionAt: Double?
    /// The application that was in front before `arm`.
    public var previousFrontmostPID: Int32?
    /// Set when the run stopped. While it is set nothing further is allowed.
    public var abortedReason: String?
    public var armedAt: Double?
    public var verification: SignedOutVerification?
    /// Live actions by UTC day, "yyyy-MM-dd".
    public var dailyActions: [String: Int] = [:]

    /// How long a signed-out reading may stand in for one a modal hides.
    public static let verificationWindow: Double = 600

    public init() {}

    enum CodingKeys: String, CodingKey {
        case actionsTaken, lastActionAt, previousFrontmostPID, abortedReason, armedAt, verification, dailyActions
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        actionsTaken = try values.decodeIfPresent(Int.self, forKey: .actionsTaken) ?? 0
        lastActionAt = try values.decodeIfPresent(Double.self, forKey: .lastActionAt)
        previousFrontmostPID = try values.decodeIfPresent(Int32.self, forKey: .previousFrontmostPID)
        abortedReason = try values.decodeIfPresent(String.self, forKey: .abortedReason)
        armedAt = try values.decodeIfPresent(Double.self, forKey: .armedAt)
        verification = try values.decodeIfPresent(SignedOutVerification.self, forKey: .verification)
        dailyActions = try values.decodeIfPresent([String: Int].self, forKey: .dailyActions) ?? [:]
    }

    /// Reads a state file's bytes. Nil bytes mean there is no file.
    public static func load(_ data: Data?) -> RunStateLoad {
        guard let data else { return .missing }
        do {
            return .loaded(try JSONDecoder().decode(RunState.self, from: data))
        } catch {
            return .unreadable("the run state does not parse")
        }
    }

    public func encoded() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(self)
    }

    public static func dayKey(_ seconds: Double) -> String {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: Date(timeIntervalSince1970: seconds))
    }

    public func secondsSinceLastAction(now: Double) -> Double? { lastActionAt.map { now - $0 } }

    public func dailyCount(now: Double) -> Int { dailyActions[Self.dayKey(now)] ?? 0 }

    public mutating func recordAction(now: Double) {
        actionsTaken += 1
        lastActionAt = now
        dailyActions[Self.dayKey(now), default: 0] += 1
    }

    /// The state after `arm`: a fresh run that keeps the per-day count.
    public func rearmed(now: Double, previousFrontmostPID: Int32?) -> RunState {
        var next = RunState()
        next.armedAt = now
        next.previousFrontmostPID = previousFrontmostPID
        let today = Self.dayKey(now)
        next.dailyActions = dailyActions.filter { $0.key >= Self.dayKey(now - 7 * 86_400) || $0.key == today }
        return next
    }

    /// A signed-out reading on this origin and path, made since the last
    /// `arm` and within the window.
    public func verificationHolds(origin: String, path: String, now: Double) -> Bool {
        guard let verification, verification.origin == origin, verification.path == path else { return false }
        if let armedAt, verification.at < armedAt { return false }
        return now >= verification.at && now - verification.at <= Self.verificationWindow
    }
}

public enum RunStateLoad: Equatable, Sendable {
    case loaded(RunState)
    case missing
    case unreadable(String)
}

// MARK: Where things live

/// The fixed places a live run reads from and writes to, all under the
/// repository root. The root is found from the probe executable, never from
/// the working directory or a flag.
public struct ProbeLocations: Equatable, Sendable {
    public let root: URL

    public init(root: URL) { self.root = root }

    /// Walks up from `start` to the directory that holds
    /// `rules/allowlist.json`.
    public static func findRoot(from start: URL, fileExists: (String) -> Bool, maxLevels: Int = 16) -> URL? {
        var current = start.standardizedFileURL
        for _ in 0..<maxLevels {
            if fileExists(current.appendingPathComponent("rules/allowlist.json").path) { return current }
            let parent = current.deletingLastPathComponent()
            if parent.path == current.path { return nil }
            current = parent
        }
        return nil
    }

    public var allowlist: URL { root.appendingPathComponent("rules/allowlist.json") }
    public var stateDirectory: URL { root.appendingPathComponent("var/probe-state", isDirectory: true) }
    public var stopFile: URL { stateDirectory.appendingPathComponent("STOP") }

    public func subjectPolicy(host: String) -> URL {
        root.appendingPathComponent("rules/subjects/\(host).policy.json")
    }

    /// One file per origin, never per process.
    public func liveState(origin: String) -> URL {
        stateDirectory.appendingPathComponent(Self.stateFileName(origin: origin))
    }

    public static func stateFileName(origin: String) -> String {
        let safe = origin.lowercased().map { character -> Character in
            character.isLetter || character.isNumber || character == "." || character == "-" ? character : "_"
        }
        return "live-" + String(safe) + ".json"
    }

    public func parity(browser: String) -> URL {
        root.appendingPathComponent("var/matrix/\(browser)/parity.json")
    }

    /// A repository-relative path, or nil for one that is absolute, empty,
    /// or climbs out.
    public func file(_ relative: String) -> URL? {
        guard !relative.isEmpty, !relative.hasPrefix("/"), !relative.contains("\\") else { return nil }
        let parts = relative.split(separator: "/", omittingEmptySubsequences: false)
        guard !parts.contains(where: { $0 == ".." || $0 == "." || $0.isEmpty }) else { return nil }
        return root.appendingPathComponent(relative)
    }
}

// MARK: The subject policy file

public enum SubjectLookup: Equatable, Sendable {
    case loaded(SubjectPolicy, sha256: String)
    case unavailable(String)

    public var policy: SubjectPolicy? {
        if case .loaded(let policy, _) = self { return policy }
        return nil
    }

    public var sha256: String? {
        if case .loaded(_, let hash) = self { return hash }
        return nil
    }
}

public enum SubjectPolicyStore {
    public static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    /// The origin must be on the allowlist, and the file at
    /// `rules/subjects/<host>.policy.json` must decode and speak for exactly
    /// that origin.
    public static func lookup(origin: String, allowlist: Data?, policyFile: Data?) -> SubjectLookup {
        guard let allowlist,
              let object = try? JSONSerialization.jsonObject(with: allowlist) as? [String: Any],
              let origins = object["origins"] as? [String]
        else { return .unavailable("the origin allowlist cannot be read") }
        guard origins.contains(origin) else { return .unavailable("the origin is not on the allowlist") }
        guard let policyFile else { return .unavailable("no reviewed policy file for this origin") }
        guard let policy = try? JSONDecoder().decode(SubjectPolicy.self, from: policyFile) else {
            return .unavailable("the policy file does not decode")
        }
        guard policy.origin == origin else { return .unavailable("the policy file speaks for another origin") }
        return .loaded(policy, sha256: sha256(policyFile))
    }
}

// MARK: Storing a capture

/// What `observe` may keep from a live page.
public enum CaptureStorage {
    /// Nil when `observe` may go ahead; otherwise why not. On a live origin
    /// no control value or query string is ever read for keeping, nothing
    /// about a signed-in page is printed, and only a page verified signed
    /// out is stored.
    public static func refusal(isLive: Bool, includeValues: Bool, storing: Bool, signedOut: SignedOutState?) -> String? {
        guard isLive else { return nil }
        if includeValues { return "--include-values is not allowed on a live origin" }
        if signedOut == .signedIn { return Refusal.notSignedOut.rawValue }
        if storing, let signedOut, signedOut != .signedOut { return Refusal.notSignedOut.rawValue }
        return nil
    }
}

// MARK: Fixture parity

public enum ParityFailure: String, Equatable, Sendable, CaseIterable {
    case unsupportedBrowser = "unsupported-browser"
    case missing
    case unreadable
    case version
    case bundle
    case variant
    case notPassed = "not-passed"
    case time
    case future
    case stale
    case channels
    case fixtures
    case reportPath = "report-path"
    case reportMissing = "report-missing"
    case reportHash = "report-hash"
    case reportContent = "report-content"
    case rules
}

/// Validates `var/matrix/<browser>/parity.json` and the report it names.
public enum ParityCheck {
    public static let channels: Set<String> = ["ax-press", "pointer", "keyboard-space", "keyboard-return"]
    public static let maximumAge: Double = 24 * 60 * 60

    public static func browserKey(bundleID: String) -> String? {
        switch bundleID {
        case "com.google.Chrome": return "chrome"
        case "com.apple.Safari": return "safari"
        default: return nil
        }
    }

    /// Every fixture rule with a live action class other than `enter-stake`
    /// and a page for the variant.
    public static func requiredFixtures(rules: Data, variant: String, fileExists: (String) -> Bool) -> Set<String>? {
        guard let object = try? JSONSerialization.jsonObject(with: rules) as? [String: Any],
              let list = object["rules"] as? [[String: Any]]
        else { return nil }
        var required: Set<String> = []
        for rule in list {
            guard let id = rule["id"] as? String,
                  let actionClass = (rule["live"] as? [String: Any])?["actionClass"] as? String,
                  actionClass != LiveActionClass.enterStake.rawValue,
                  let path = (rule["scope"] as? [String: Any])?["path"] as? String
            else { continue }
            let page = variant == "native" ? path.replacingOccurrences(of: ".html", with: ".native.html") : path
            if fileExists("fixtures/pages" + page) { required.insert(id) }
        }
        return required
    }

    static func parseTime(_ text: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: text)
    }

    /// Nil when the parity evidence holds for this browser now.
    ///
    /// - Parameters:
    ///   - read: reads a repository-relative file, nil when it is absent.
    ///   - fileExists: whether a repository-relative file exists.
    public static func evaluate(
        parity: Data?, bundleID: String, now: Date,
        read: (String) -> Data?, fileExists: (String) -> Bool
    ) -> ParityFailure? {
        guard browserKey(bundleID: bundleID) != nil else { return .unsupportedBrowser }
        guard let parity else { return .missing }
        guard let record = try? JSONSerialization.jsonObject(with: parity) as? [String: Any] else { return .unreadable }
        guard record["version"] as? Int == 2 else { return .version }
        guard record["bundleID"] as? String == bundleID else { return .bundle }
        guard let variant = record["variant"] as? String, ["native", "repaired"].contains(variant) else { return .variant }
        guard record["passed"] as? Bool == true else { return .notPassed }
        guard let stamp = record["completedAt"] as? String, let completed = parseTime(stamp) else { return .time }
        guard completed <= now else { return .future }
        guard now.timeIntervalSince(completed) <= maximumAge else { return .stale }
        guard let channelList = record["channels"] as? [String], channelList.count == channels.count,
              Set(channelList) == channels
        else { return .channels }
        guard let fixtures = record["fixtures"] as? [String], !fixtures.isEmpty,
              fixtures == fixtures.sorted(), Set(fixtures).count == fixtures.count
        else { return .fixtures }
        guard let rules = read("rules/fixtures.rules.json"),
              let required = requiredFixtures(rules: rules, variant: variant, fileExists: fileExists),
              !required.isEmpty
        else { return .rules }
        guard required.isSubset(of: Set(fixtures)) else { return .fixtures }

        guard let reportPath = record["report"] as? String, !reportPath.isEmpty, !reportPath.hasPrefix("/"),
              !reportPath.split(separator: "/", omittingEmptySubsequences: false).contains(where: { $0 == ".." || $0.isEmpty })
        else { return .reportPath }
        guard let report = read(reportPath) else { return .reportMissing }
        guard let hash = record["reportSHA256"] as? String, hash == SubjectPolicyStore.sha256(report) else {
            return .reportHash
        }
        guard let body = try? JSONSerialization.jsonObject(with: report) as? [String: Any],
              body["passed"] as? Bool == true, body["fullRun"] as? Bool == true,
              body["bundleID"] as? String == bundleID, body["variant"] as? String == variant,
              let reportChannels = body["channels"] as? [String], Set(reportChannels) == channels,
              let rows = body["rows"] as? [[String: Any]], !rows.isEmpty
        else { return .reportContent }
        var seen: [String: Set<String>] = [:]
        for row in rows {
            let passed = row["pass"] as? Bool == true
            let divergence = (row["divergence"] as? String).map { !$0.isEmpty } ?? false
            guard passed || divergence, let fixture = row["fixture"] as? String, let channel = row["channel"] as? String
            else { return .reportContent }
            seen[fixture, default: []].insert(channel)
        }
        guard Set(seen.keys) == Set(fixtures) else { return .reportContent }
        for fixture in required where seen[fixture] != channels { return .reportContent }
        return nil
    }
}

// MARK: The effect of an action

/// What a live action must visibly have done.
public enum EffectExpectation: Equatable, Sendable {
    case pressed
    case notPressed
    case expandedChanged(from: Bool?)
    case chosen
    case overlayGone(container: Markup, path: [Int])
    case holds(String)

    public var name: String {
        switch self {
        case .pressed: return "the toggle reads pressed"
        case .notPressed: return "the toggle reads not pressed"
        case .expandedChanged: return "the section's expanded state changed"
        case .chosen: return "the tab reads chosen"
        case .overlayGone: return "the overlay is gone and the page is the same page"
        case .holds: return "the field holds exactly the typed amount"
        }
    }

    /// The effect is read from the whole page, not only the control.
    public var needsPage: Bool {
        if case .overlayGone = self { return true }
        return false
    }
}

public enum EffectCheck {
    /// How long the effect may take to show.
    public static let timeout: Double = 2.0

    public static func expectation(
        command: ProbeCommand, actionClass: LiveActionClass?, control: AXNode, tree: AXNode,
        condition: PageCondition, subject: SubjectPolicy?, typed: String?
    ) -> EffectExpectation? {
        if command == .type { return .holds(typed ?? "") }
        guard command != .tabTo, let actionClass else { return nil }
        switch actionClass {
        case .addSelection: return .pressed
        case .removeSelection: return .notPressed
        case .toggleSection: return .expandedChanged(from: control.expanded)
        case .switchTab: return .chosen
        case .enterStake: return .holds(typed ?? "")
        case .dismissOverlay:
            guard case .overlay(let facts) = condition, let container = tree.node(at: facts.containerPath),
                  let declaration = subject?.overlays.first(where: { $0.container.matches(container) })
            else { return .overlayGone(container: Markup(), path: []) }
            return .overlayGone(container: declaration.container, path: facts.containerPath)
        }
    }

    /// - Parameters:
    ///   - control: the control read again after the action, or nil when it
    ///     could not be read.
    ///   - page: the web area read again, for an overlay.
    ///   - samePage: origin and path are what they were.
    public static func satisfied(
        _ expectation: EffectExpectation, control: AXNode?, page: AXNode?, samePage: Bool
    ) -> Bool {
        guard samePage else { return false }
        switch expectation {
        case .pressed: return control?.checked == "1"
        case .notPressed: return control?.checked == "0"
        case .expandedChanged(let before):
            guard let before, let after = control?.expanded else { return false }
            return after != before
        case .chosen: return control?.selected == true || control?.checked == "1"
        case .holds(let typed):
            return !typed.isEmpty && control?.value == typed
        case .overlayGone(let container, _):
            guard let page, !container.isEmpty, !page.subtreeTruncated else { return false }
            return !page.all { PageClassifier.isDialog($0) }.contains {
                container.matches($0.node) && PageClassifier.isSized($0.node)
            }
        }
    }
}
