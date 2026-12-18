import Foundation

/// Appends validated fixer events to a local JSONL file.
///
/// Only `FixerEvent` values can be written, and those can only be built by
/// `FixerEventValidator`, so nothing outside the closed schema reaches disk.
public final class TelemetrySink: @unchecked Sendable {
    private let fileURL: URL
    private let queue = DispatchQueue(label: "a11y-harness.telemetry")
    private let encoder: JSONEncoder

    public init(fileURL: URL) {
        self.fileURL = fileURL
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        self.encoder = encoder
    }

    public var url: URL { fileURL }

    /// Writes one event as one line. Returns after the line is on disk.
    @discardableResult
    public func append(_ event: FixerEvent) -> Bool {
        queue.sync {
            do {
                var line = try encoder.encode(event)
                line.append(0x0A)
                let directory = fileURL.deletingLastPathComponent()
                try FileManager.default.createDirectory(
                    at: directory, withIntermediateDirectories: true)
                if FileManager.default.fileExists(atPath: fileURL.path) {
                    let handle = try FileHandle(forWritingTo: fileURL)
                    defer { try? handle.close() }
                    try handle.seekToEnd()
                    try handle.write(contentsOf: line)
                } else {
                    try line.write(to: fileURL, options: .atomic)
                }
                return true
            } catch {
                return false
            }
        }
    }
}
