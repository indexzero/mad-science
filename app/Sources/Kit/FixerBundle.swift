import CryptoKit
import Foundation

/// The generated fixer core, its validated rule data, and any enabled user
/// scripts, as produced by the `core/` build.
///
/// The same `core/dist/bootstrap.json` feeds the Safari and Chrome extension
/// adapters, so all three hosts run identical rule data.
public struct FixerBundle: Sendable, Equatable {
    public enum RunAt: String, Sendable, Equatable {
        case documentStart = "document_start"
        case documentEnd = "document_end"
        case documentIdle = "document_idle"
    }

    public struct UserScript: Sendable, Equatable {
        public let id: String
        /// SHA-256 of the built file. It pins the bytes this host loads.
        public let hash: String
        /// The digest the script reports in its `userscript-ran` events, as
        /// the shared bootstrap file pins it. Match an event to a script by
        /// this value, not by `hash`: a file cannot hold the SHA-256 of its
        /// own bytes, so the two differ. Nil when the bootstrap file was
        /// written before the format carried the key.
        public let eventHash: String?
        public let runAt: RunAt
        public let source: String
    }

    public enum LoadError: Error, Equatable, Sendable {
        case missing(String)
        case malformed(String)
        case hashMismatch(String)
    }

    public let coreSource: String
    public let bootstrapSource: String
    public let coreHash: String
    public let rulesHash: String
    public let ruleCount: Int
    public let allowlistedOrigins: [String]
    public let userScripts: [UserScript]

    public static let bootstrapGlobal = "__A11Y_FIXER_BOOTSTRAP__"

    public static func load(
        paths: HarnessPaths,
        includeUserScripts: Bool = true
    ) throws -> FixerBundle {
        let coreData = try read(paths.coreBundle, label: "core/dist/fixer.iife.js")
        let bootstrapData = try read(paths.bootstrap, label: "core/dist/bootstrap.json")

        guard let coreSource = String(data: coreData, encoding: .utf8) else {
            throw LoadError.malformed("core/dist/fixer.iife.js")
        }
        guard let top = try? JSONSerialization.jsonObject(with: bootstrapData) as? [String: Any],
              let bundle = top["bundle"] as? [String: Any],
              let rules = bundle["rules"] as? [Any],
              let allowlist = top["allowlist"] as? [String: Any],
              let origins = allowlist["origins"] as? [String],
              let build = top["build"] as? [String: Any],
              let coreHash = build["coreHash"] as? String,
              let rulesHash = build["rulesHash"] as? String
        else {
            throw LoadError.malformed("core/dist/bootstrap.json")
        }

        // Refuse a core file that is not the one the build recorded.
        guard sha256Hex(coreData) == coreHash else {
            throw LoadError.hashMismatch("core/dist/fixer.iife.js")
        }

        let payload: [String: Any] = [
            "adapter": "wkwebview",
            "bundle": bundle,
            "allowlist": allowlist,
            "build": ["coreHash": coreHash, "rulesHash": rulesHash],
        ]
        let payloadData = try JSONSerialization.data(
            withJSONObject: payload, options: [.sortedKeys])
        guard let payloadText = String(data: payloadData, encoding: .utf8) else {
            throw LoadError.malformed("core/dist/bootstrap.json")
        }
        let bootstrapSource = "globalThis.\(bootstrapGlobal) = \(payloadText);"

        var scripts: [UserScript] = []
        if includeUserScripts, let entries = top["userscripts"] as? [[String: Any]] {
            for entry in entries {
                guard let id = entry["id"] as? String,
                      FixerEventValidator.isIdentifier(id),
                      let hash = entry["hash"] as? String,
                      let runAtText = entry["runAt"] as? String,
                      let runAt = RunAt(rawValue: runAtText)
                else {
                    throw LoadError.malformed("core/dist/bootstrap.json userscripts")
                }
                let file = paths.userScriptsDirectory.appendingPathComponent("\(id).iife.js")
                let data = try read(file, label: "core/dist/userscripts/\(id).iife.js")
                guard sha256Hex(data) == hash else {
                    throw LoadError.hashMismatch("core/dist/userscripts/\(id).iife.js")
                }
                guard let source = String(data: data, encoding: .utf8) else {
                    throw LoadError.malformed("core/dist/userscripts/\(id).iife.js")
                }
                var eventHash: String?
                if let raw = entry["eventHash"] {
                    guard let text = raw as? String, isSha256Hex(text) else {
                        throw LoadError.malformed("core/dist/bootstrap.json userscripts")
                    }
                    // Not taken on trust: it is the digest these bytes carry
                    // of themselves. Bytes that carry none report none, and
                    // their SHA-256 is no event's hash.
                    guard let carried = digestCarried(by: source), text == carried else {
                        throw LoadError.hashMismatch("core/dist/userscripts/\(id).iife.js eventHash")
                    }
                    eventHash = text
                }
                scripts.append(
                    UserScript(id: id, hash: hash, eventHash: eventHash, runAt: runAt, source: source))
            }
        }

        return FixerBundle(
            coreSource: coreSource,
            bootstrapSource: bootstrapSource,
            coreHash: coreHash,
            rulesHash: rulesHash,
            ruleCount: rules.count,
            allowlistedOrigins: origins,
            userScripts: scripts)
    }

    public static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    static func isSha256Hex(_ text: String) -> Bool {
        text.utf16.count == 64 && FixerEventValidator.isHex(text)
    }

    /// The digest a user-script bundle carries of itself, or nil when it
    /// carries none.
    ///
    /// The core build hashes each bundle while 64 zeros stand where the digest
    /// will go, then writes the digest over them. A candidate is that digest
    /// when it appears in the text exactly once and putting the zeros back
    /// reproduces it.
    public static func digestCarried(by source: String) -> String? {
        guard let pattern = try? NSRegularExpression(
            pattern: "(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])")
        else { return nil }
        let text = source as NSString
        var candidates: [String] = []
        for match in pattern.matches(in: source, range: NSRange(location: 0, length: text.length)) {
            let candidate = text.substring(with: match.range)
            if !candidates.contains(candidate) { candidates.append(candidate) }
        }
        let zeros = String(repeating: "0", count: 64)
        let own = candidates.filter { candidate in
            let parts = source.components(separatedBy: candidate)
            guard parts.count == 2 else { return false }
            return sha256Hex(Data(parts.joined(separator: zeros).utf8)) == candidate
        }
        return own.count == 1 ? own[0] : nil
    }

    private static func read(_ url: URL, label: String) throws -> Data {
        guard let data = try? Data(contentsOf: url) else {
            throw LoadError.missing(label)
        }
        return data
    }
}
