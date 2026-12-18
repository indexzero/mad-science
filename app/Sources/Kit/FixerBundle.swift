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
        public let hash: String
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
                scripts.append(UserScript(id: id, hash: hash, runAt: runAt, source: source))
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

    private static func read(_ url: URL, label: String) throws -> Data {
        guard let data = try? Data(contentsOf: url) else {
            throw LoadError.missing(label)
        }
        return data
    }
}
