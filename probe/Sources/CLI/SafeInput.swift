import A11yProbeKit
import AppKit
import ApplicationServices
import AXorcist
import Foundation

enum ProbeError: Error, CustomStringConvertible {
    case usage(String)
    case notPermitted(String)
    case target(String)
    case refused(Refusal)
    case pin(PinFailure)
    case stopped(String)
    case condition(String)
    /// The run state cannot be read, parsed, or written, or was never armed.
    case state(String)
    case failed(String)

    var description: String {
        switch self {
        case .usage(let text): return "usage: \(text)"
        case .notPermitted(let text): return "not-permitted: \(text)"
        case .target(let text): return "target: \(text)"
        case .refused(let refusal): return "refused: \(refusal.rawValue)"
        case .pin(let failure): return "target-invalid: \(failure.rawValue)"
        case .stopped(let text): return "stopped: \(text)"
        case .condition(let text): return "page-condition: \(text)"
        case .state(let text): return "run-state: \(text)"
        case .failed(let text): return "failed: \(text)"
        }
    }

    /// A short machine-readable class for the JSON result.
    var kind: String {
        switch self {
        case .usage: return "usage"
        case .notPermitted: return "not-permitted"
        case .target: return "target"
        case .refused: return "refused"
        case .pin: return "target-invalid"
        case .stopped: return "stopped"
        case .condition: return "page-condition"
        case .state: return "run-state"
        case .failed: return "failed"
        }
    }
}

/// Trusted pointer and keyboard input, with the checks the input libraries
/// do not make: an emergency stop, an exact frontmost-and-focused target, and
/// a hit test for pointer clicks.
///
/// Pointer movement is one direct move followed by a click. There is no
/// easing, jitter, or other humanization anywhere in the probe.
@MainActor
enum SafeInput {
    static let stopFlags: CGEventFlags = [.maskControl, .maskAlternate, .maskCommand]

    /// Holding Control, Option, and Command together stops the run. So does a
    /// file named `STOP` in any of the given state directories; the caller
    /// always includes the fixed one under the repository root.
    static func emergencyStop(stateDirectories: [URL]) -> String? {
        if CGEventSource.flagsState(.hidSystemState).isSuperset(of: stopFlags) {
            return "Control+Option+Command is held"
        }
        for directory in stateDirectories
        where FileManager.default.fileExists(atPath: directory.appendingPathComponent("STOP").path) {
            return "a STOP file is present at \(directory.appendingPathComponent("STOP").path)"
        }
        return nil
    }

    static func requirePostEventAccess() throws {
        guard AXIsProcessTrusted() else {
            throw ProbeError.notPermitted("Accessibility is not granted to this process context")
        }
        guard CGPreflightPostEventAccess() else {
            throw ProbeError.notPermitted("this process context may not post input events")
        }
    }

    static func click(at point: (x: Double, y: Double), pinnedPID: pid_t) throws {
        guard AXBridge.pidAtPoint(x: point.x, y: point.y) == pinnedPID else {
            throw ProbeError.pin(.notFrontmost)
        }
        let target = CGPoint(x: point.x, y: point.y)
        try InputDriver.move(to: target)
        Thread.sleep(forTimeInterval: 0.08)
        try InputDriver.click(at: target)
    }

    static func key(_ key: SpecialKey, modifiers: CGEventFlags = []) throws {
        try InputDriver.tapKey(key, modifiers: modifiers)
    }

    static func type(_ text: String) throws {
        try InputDriver.type(text, delayPerCharacter: 0.03)
    }
}
