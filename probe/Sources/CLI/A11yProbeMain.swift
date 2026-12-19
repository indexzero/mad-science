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
        case "help", "--help", "-h":
            Self.printUsageAndExit()
        default:
            // Observation and action commands. Each prints one JSON object.
            Foundation.exit(ProbeCLI.run(Array(CommandLine.arguments.dropFirst())))
        }
    }

    private static func printUsageAndExit() -> Never {
        FileHandle.standardError.write(Data(
            """
            usage: A11yProbe permissions | request-accessibility | request-screen-recording |
                   request-safari-automation | verify-safari-javascript

            Read-only (never changes focus or sends input):
              browsers
              targets  --bundle <id>
              observe  --bundle <id> --origin <origin>[,<origin>] [--pid N] [--window N]
                       [--out file] [--scope webarea|window] [--max-depth N] [--max-nodes N]
                       [--include-values] [--markers file]
              locate   --bundle <id> --origin <origin>
                       (--dom-id <id> | --role <r> --name <n> | --dom-class <c> --index N)
              focused  --bundle <id> --origin <origin>
              diff     --left <capture.json> --right <capture.json> [--limit N]
              judge    --capture <capture.json>
                       (reads a file only; prints the policy's decisions as counts)

            Input (pinned target only; checked against the action policy first):
              arm      --bundle <id> --origin <origin> [--no-wait]
              disarm   --bundle <id> [--pid N] [--origin <live origin>]   (gives focus back; sends nothing)
              press    <target> <element> --action-class <class>
              click    <target> <element> --action-class <class>
              tab-to   <target> <element> [--max N] [--option-tab]
              key      <target> <element> --action-class <class> --key return|space
              type     <target> <element> [--text <digits>]

            A loopback origin is a local fixture. Any other origin is a live subject: it must
            be on rules/allowlist.json, and it also needs --expect-path <path>, an armed run,
            the reviewed policy rules/subjects/<host>.policy.json, the fixture parity record
            var/matrix/<chrome|safari>/parity.json, and a page that policy verifies as signed
            out. Every one of those is read under the repository root found from this
            executable; neither the working directory nor a flag can replace them.
            Stop any run by holding Control+Option+Command or creating var/probe-state/STOP
            under the repository root.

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
