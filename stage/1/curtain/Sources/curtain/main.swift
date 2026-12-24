import AppKit
import ApplicationServices

// The setup script runs the actual binary so macOS evaluates its permissions.
// Exit before creating NSApplication, the idle timer, or the input tap.
if CommandLine.arguments.dropFirst().first == "--check-curtain-permission" {
    let granted: Bool
    switch Array(CommandLine.arguments.dropFirst(2)) {
    case ["accessibility"]: granted = AXIsProcessTrusted()
    case ["input-monitoring"]: granted = CGPreflightListenEventAccess()
    default: exit(EX_USAGE)
    }
    exit(granted ? EXIT_SUCCESS : EX_NOPERM)
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
#if DEBUG
app.setActivationPolicy(.regular)
let menu = NSMenu()
let applicationMenu = NSMenu()
applicationMenu.addItem(withTitle: "Quit Curtain", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
menu.addItem(withTitle: "Curtain", action: nil, keyEquivalent: "").submenu = applicationMenu
app.mainMenu = menu
#else
app.setActivationPolicy(.accessory)
#endif
app.run()
