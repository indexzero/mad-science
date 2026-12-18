import Foundation

/// Locations inside the repository that the development shell reads at run
/// time. Reading from the working tree, not from copied bundle resources,
/// lets a rebuilt core or an edited rule take effect on the next reload.
public struct HarnessPaths: Equatable, Sendable {
    public let root: URL

    public init(root: URL) {
        self.root = root.standardizedFileURL
    }

    public var coreBundle: URL { root.appendingPathComponent("core/dist/fixer.iife.js") }
    public var bootstrap: URL { root.appendingPathComponent("core/dist/bootstrap.json") }
    public var userScriptsDirectory: URL {
        root.appendingPathComponent("core/dist/userscripts", isDirectory: true)
    }
    public var telemetryFile: URL {
        root.appendingPathComponent("var/telemetry/fixer-events.jsonl")
    }

    /// Resolves the repository root from, in order: a `--root <path>`
    /// argument, the `A11Y_HARNESS_ROOT` environment variable, or the nearest
    /// ancestor of the app bundle that looks like the repository.
    public static func resolve(
        arguments: [String],
        environment: [String: String],
        bundleURL: URL,
        fileManager: FileManager = .default
    ) -> HarnessPaths? {
        if let index = arguments.firstIndex(of: "--root"), arguments.indices.contains(index + 1) {
            return validated(URL(fileURLWithPath: arguments[index + 1], isDirectory: true), fileManager)
        }
        if let value = environment["A11Y_HARNESS_ROOT"], !value.isEmpty {
            return validated(URL(fileURLWithPath: value, isDirectory: true), fileManager)
        }
        var candidate = bundleURL.standardizedFileURL
        for _ in 0..<10 {
            candidate = candidate.deletingLastPathComponent()
            if let found = validated(candidate, fileManager) { return found }
            if candidate.path == "/" { break }
        }
        return nil
    }

    private static func validated(_ url: URL, _ fileManager: FileManager) -> HarnessPaths? {
        var isDirectory: ObjCBool = false
        let marker = url.appendingPathComponent("project.yml").path
        let core = url.appendingPathComponent("core").path
        guard fileManager.fileExists(atPath: marker),
              fileManager.fileExists(atPath: core, isDirectory: &isDirectory),
              isDirectory.boolValue
        else { return nil }
        return HarnessPaths(root: url)
    }
}
