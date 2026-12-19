import AppKit
import Testing
@testable import curtain

@MainActor
@Test(.enabled(if: CGMainDisplayID() != kCGNullDirectDisplay, "Requires a display"))
func curtainCoversDisplayAndScreenSaverOverlays() throws {
    _ = NSApplication.shared
    let screens = NSScreen.screens
    try #require(!screens.isEmpty)
    for screen in screens {
        // Inspect the actual window without ordering it onto the user's desktop.
        let window = CurtainWindow(screen: screen)
        #expect(window.frame == screen.frame)
        #expect(window.level.rawValue > NSWindow.Level.screenSaver.rawValue)
        #if DEBUG
        #expect(window.hidesOnDeactivate)
        #expect(CurtainController.presentationOptions == [.hideDock, .hideMenuBar])
        #endif
    }
}
