import AXorcist
import ApplicationServices
import Foundation
import PeekabooAutomationKit

private enum SafariAutomationState: String, Codable, Sendable {
    case granted
    case consentRequired
    case denied
    case targetNotRunning
    case error
}

private struct SafariAutomationPermission: Sendable {
    let state: SafariAutomationState
    let status: Int32
}

private struct PermissionStatus: Codable {
    let accessibility: Bool
    let screenRecording: Bool
    let safariAutomation: SafariAutomationState
    let safariAutomationStatus: Int32
}

@main
struct A11yProbeMain {
    @MainActor
    static func main() async {
        guard let command = CommandLine.arguments.dropFirst().first else {
            Self.printUsageAndExit()
        }

        switch command {
        case "permissions":
            let automation = await Self.safariAutomationPermission(askUserIfNeeded: false)
            Self.printPermissionStatus(automation: automation)
        case "request-accessibility":
            let permissions = PermissionsService()
            _ = permissions.requestAccessibilityPermission(interactive: true)
            let automation = await Self.safariAutomationPermission(askUserIfNeeded: false)
            Self.printPermissionStatus(automation: automation)
        case "request-screen-recording":
            let permissions = PermissionsService()
            _ = permissions.requestScreenRecordingPermission(interactive: true)
            let automation = await Self.safariAutomationPermission(askUserIfNeeded: false)
            Self.printPermissionStatus(automation: automation)
        case "request-safari-automation":
            let automation = await Self.safariAutomationPermission(askUserIfNeeded: true)
            Self.printPermissionStatus(automation: automation)
        case "verify-safari-javascript":
            Self.verifySafariJavaScript()
        default:
            Self.printUsageAndExit()
        }
    }

    private static func printUsageAndExit() -> Never {
        FileHandle.standardError.write(Data(
            """
            usage: A11yProbe permissions | request-accessibility | request-screen-recording |
                   request-safari-automation | verify-safari-javascript
            """.utf8))
        Foundation.exit(64)
    }

    @MainActor
    private static func printPermissionStatus(automation: SafariAutomationPermission) {
        let permissions = PermissionsService()
        let status = PermissionStatus(
            accessibility: AXPermissionHelpers.hasAccessibilityPermissions(),
            screenRecording: permissions.checkScreenRecordingPermission(),
            safariAutomation: automation.state,
            safariAutomationStatus: automation.status)

        do {
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys]
            FileHandle.standardOutput.write(try encoder.encode(status))
            FileHandle.standardOutput.write(Data("\n".utf8))
        } catch {
            FileHandle.standardError.write(Data("A11yProbe: \(error)\n".utf8))
            Foundation.exit(1)
        }
    }

    private static func safariAutomationPermission(
        askUserIfNeeded: Bool
    ) async -> SafariAutomationPermission {
        await Task.detached {
            let target = NSAppleEventDescriptor(bundleIdentifier: "com.apple.Safari")
            guard let descriptor = target.aeDesc else {
                return SafariAutomationPermission(state: .error, status: -1)
            }

            let status = AEDeterminePermissionToAutomateTarget(
                descriptor,
                AEEventClass(typeWildCard),
                AEEventID(typeWildCard),
                askUserIfNeeded)

            let state: SafariAutomationState
            if status == noErr {
                state = .granted
            } else if status == OSStatus(errAEEventWouldRequireUserConsent) {
                state = .consentRequired
            } else if status == errAEEventNotPermitted {
                state = .denied
            } else if status == procNotFound {
                state = .targetNotRunning
            } else {
                state = .error
            }
            return SafariAutomationPermission(state: state, status: status)
        }.value
    }

    private static func verifySafariJavaScript() -> Never {
        let source = """
        tell application "Safari"
          if not (exists front window) then error "Safari has no window"
          do JavaScript "'a11y-harness-permissions'" in current tab of front window
        end tell
        """
        var error: NSDictionary?
        let result = NSAppleScript(source: source)?.executeAndReturnError(&error)
        if result?.stringValue == "a11y-harness-permissions" {
            FileHandle.standardOutput.write(Data("a11y-harness-permissions\n".utf8))
            Foundation.exit(0)
        }

        let details = error.map(String.init(describing:)) ?? "unknown AppleScript error"
        FileHandle.standardError.write(Data("A11yProbe: \(details)\n".utf8))
        Foundation.exit(1)
    }
}
