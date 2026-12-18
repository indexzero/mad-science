import Foundation

/// The installed browsers the harness measures, read from their bundles.
///
/// Versions are read, never guessed. A browser that is missing or unreadable
/// is reported as absent.
public struct InstalledBrowser: Equatable, Sendable, Codable {
    public enum Product: String, Sendable, Codable, CaseIterable {
        case safari
        case chrome
    }

    public let product: Product
    public let engine: String
    public let bundleID: String
    public let version: String
    public let build: String
    public let path: String
}

public enum BrowserInventory {
    public struct Location: Sendable {
        public let product: InstalledBrowser.Product
        public let engine: String
        public let expectedBundleID: String
        public let path: String
    }

    public static let defaultLocations: [Location] = [
        Location(
            product: .safari, engine: "WebKit",
            expectedBundleID: "com.apple.Safari",
            path: "/Applications/Safari.app"),
        Location(
            product: .chrome, engine: "Blink",
            expectedBundleID: "com.google.Chrome",
            path: "/Applications/Google Chrome.app"),
    ]

    public static func installed(
        locations: [Location] = defaultLocations
    ) -> [InstalledBrowser] {
        locations.compactMap { read($0) }
    }

    public static func read(_ location: Location) -> InstalledBrowser? {
        let plistURL = URL(fileURLWithPath: location.path)
            .appendingPathComponent("Contents/Info.plist")
        guard let data = try? Data(contentsOf: plistURL),
              let plist = try? PropertyListSerialization.propertyList(from: data, format: nil),
              let info = plist as? [String: Any],
              let bundleID = info["CFBundleIdentifier"] as? String,
              bundleID == location.expectedBundleID,
              let version = info["CFBundleShortVersionString"] as? String, !version.isEmpty
        else { return nil }
        let build = info["CFBundleVersion"] as? String ?? ""
        return InstalledBrowser(
            product: location.product,
            engine: location.engine,
            bundleID: bundleID,
            version: version,
            build: build,
            path: location.path)
    }
}
