import AppKit
import CurtainCore

/// One borderless black window per screen.
/// Design section 5.4. The content view is a plain NSView so a later
/// run can swap in a canvas (design section 4.3).
@MainActor
final class CurtainWindow: NSWindow {
    /// The window feed. Set by `CurtainController`, which forwards to
    /// `AppDelegate.handleChord`. Fed only when the local event monitor
    /// of `AppDelegate` is not installed (rider R-4, one path per event).
    var onChord: (ChordEvent) -> Void = { _ in }

    init(screen: NSScreen) {
        let frame = screen.frame
        super.init(
            contentRect: frame, styleMask: .borderless,
            backing: .buffered, defer: false)
        // Wispr Flow's floating panel uses the screen saver level.
        level = NSWindow.Level(rawValue: NSWindow.Level.screenSaver.rawValue + 1)
        setFrame(frame, display: false)
        #if DEBUG
        hidesOnDeactivate = true
        #endif
        isOpaque = true
        backgroundColor = .black
        hasShadow = false
        ignoresMouseEvents = false
        isReleasedWhenClosed = false
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        contentView = NSView(frame: NSRect(origin: .zero, size: frame.size))
    }

    override var canBecomeKey: Bool { true }

    #if DEBUG
    /// Match bare Escape or Command-Q. Command-Option-Escape belongs to macOS.
    static func isDebugQuit(_ event: NSEvent) -> Bool {
        guard event.type == .keyDown else { return false }
        let modifiers = event.modifierFlags.intersection([.command, .option, .control, .shift])
        return (event.keyCode == 53 && modifiers.isEmpty)
            || (event.charactersIgnoringModifiers == "q" && modifiers == [.command])
    }
    #endif

    /// Build the `ChordEvent` of one key event. Modifiers are read over
    /// control, option, command, and shift only. `event.timestamp` is
    /// seconds since system startup, the chord clock (design 5.2, Clock).
    static func chordEvent(from event: NSEvent) -> ChordEvent {
        var modifiers = ChordModifiers()
        let flags = event.modifierFlags
        if flags.contains(.control) { modifiers.insert(.control) }
        if flags.contains(.option) { modifiers.insert(.option) }
        if flags.contains(.command) { modifiers.insert(.command) }
        if flags.contains(.shift) { modifiers.insert(.shift) }
        return ChordEvent(
            kind: event.type == .keyUp ? .keyUp : .keyDown,
            timestamp: event.timestamp,
            keyCode: Int64(event.keyCode),
            modifiers: modifiers,
            isRepeat: event.type == .keyDown && event.isARepeat)
    }

    override func keyDown(with event: NSEvent) {
        #if DEBUG
        if Self.isDebugQuit(event) {
            log("debug quit shortcut: terminating")
            NSApplication.shared.terminate(nil)
            return
        }
        #endif
        onChord(Self.chordEvent(from: event))
    }

    override func keyUp(with event: NSEvent) {
        onChord(Self.chordEvent(from: event))
    }
}

/// Raises and drops the curtain windows. Design section 5.4.
@MainActor
final class CurtainController {
    private var windows: [CurtainWindow] = []
    /// Rider R-3: `NSCursor.hide()` runs once per `unhide()`.
    private var cursorHidden = false
    /// Rider B3-F1: the empty screen list is logged once, not once per tick.
    private var loggedNoScreens = false

    /// Forwarded to every window's `onChord`. Set by `AppDelegate`.
    var onChord: (ChordEvent) -> Void = { _ in }

    #if DEBUG
    static let presentationOptions: NSApplication.PresentationOptions = [.hideDock, .hideMenuBar]
    #else
    static let presentationOptions: NSApplication.PresentationOptions = [
        .hideDock, .hideMenuBar, .disableProcessSwitching,
        .disableForceQuit, .disableSessionTermination,
    ]
    #endif

    /// true while at least one window is up.
    var isUp: Bool { !windows.isEmpty }

    /// One window per `NSScreen.screens`. Idempotent: when the windows
    /// exist it creates none and repeats only the presentation options
    /// and `activate()`. The cursor is hidden once per drop (R-3).
    /// `activate()` is best effort. The tap is the barrier.
    /// Rider B3-F1: with no screens it logs once and returns. It sets no
    /// kiosk state and hides no cursor, so `isUp` and the side effects agree.
    func raise() {
        if windows.isEmpty {
            let screens = NSScreen.screens
            if screens.isEmpty {
                if !loggedNoScreens {
                    log("no screens: curtain not raised")
                    loggedNoScreens = true
                }
                return
            }
            loggedNoScreens = false
            for screen in screens {
                let window = CurtainWindow(screen: screen)
                window.onChord = { [weak self] event in self?.onChord(event) }
                window.makeKeyAndOrderFront(nil)
                windows.append(window)
            }
            log("curtain raised on \(windows.count) screen(s)")
        }
        NSApplication.shared.presentationOptions = Self.presentationOptions
        NSApplication.shared.activate()
        updateCursor()
    }

    func updateCursor() {
        #if DEBUG
        let shouldHide = isUp && NSApplication.shared.isActive
        #else
        let shouldHide = isUp
        #endif
        guard shouldHide != cursorHidden else { return }
        if shouldHide {
            NSCursor.hide()
        } else {
            NSCursor.unhide()
        }
        cursorHidden = shouldHide
    }

    /// Order out and release every window, unhide the cursor once,
    /// reset the presentation options. `source` names the feed that
    /// dropped the curtain, for the log line.
    func drop(by source: String) {
        guard isUp else { return }
        for window in windows {
            window.onChord = { _ in }
            window.orderOut(nil)
        }
        windows.removeAll()
        updateCursor()
        NSApplication.shared.presentationOptions = []
        log("curtain dropped by \(source)")
    }

    /// If up: drop and raise again so the window set matches the screens.
    func screensChanged() {
        guard isUp else { return }
        #if DEBUG
        // Reconcile on activation if a display changes while another app is in front.
        guard NSApplication.shared.isActive else { return }
        #endif
        let screens = NSScreen.screens
        // Hiding the menu bar can change the usable area without changing any display frame.
        guard windows.map(\.frame) != screens.map(\.frame) else { return }
        log("screens changed: \(screens.count) screen(s)")
        drop(by: "screen change")
        raise()
    }
}
