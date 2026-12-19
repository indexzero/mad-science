import AppKit
import CurtainCore

/// The feed that delivered a chord verdict. Named in the drop log line.
enum ChordFeed: String {
    /// The local event monitor of `AppDelegate` (rider R-4).
    case windowMonitor = "window monitor feed"
    /// `CurtainWindow.keyDown` and `keyUp`, when the monitor is absent.
    case windowOverride = "window override feed"
    /// `ChordDetector.poll` from the tick.
    case tickPoll = "tick poll"
    /// The HID event tap of `InputTap` (dispatch 3).
    case tap = "tap feed"
}

/// Owns every side-effecting object and runs the tick. Design section
/// 5.4. Everything here runs on the main actor.
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private let store = ConfigStore()
    private let curtain = CurtainController()
    private let power = PowerController()
    #if !DEBUG
    private let tap = InputTap()
    #endif
    private var detector = ChordDetector()
    private var config = Config.defaults
    /// System uptime of the last chord drop. nil before any drop.
    private var droppedAt: Double?
    /// `Schedule.awake` of the last tick, for the wake handler.
    private var lastAwake = false
    private var timer: Timer?
    private var keyMonitor: Any?
    private var wakeObserver: (any NSObjectProtocol)?
    private var screenObserver: (any NSObjectProtocol)?

    func applicationDidFinishLaunching(_ note: Notification) {
        config = store.read()
        detector = ChordDetector(
            keyCode: config.chordKeyCode,
            modifiers: config.chordModifiers,
            holdSeconds: config.chordHoldSeconds)
        installKeyMonitor()
        curtain.onChord = { [weak self] event in
            self?.handleChord(event, from: .windowOverride)
        }
        #if DEBUG
        log("debug curtain: press Escape or Command-Q to quit while the curtain is focused")
        #else
        tap.onChord = { [weak self] event in
            self?.handleChord(event, from: .tap)
        }
        // Design section 5.5, "Accessibility": the check runs on launch
        // with the prompt, before the curtain can hide the dialog.
        if !tap.checkTrust() {
            log("accessibility not granted: the tap will be unavailable")
        }
        #endif
        wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didWakeNotification, object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.didWake() }
        }
        screenObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.curtain.screensChanged() }
        }
        startTimer(seconds: config.tickSeconds)
        log("curtain started: tick \(config.tickSeconds) s, idle threshold \(config.idleThresholdSeconds) s")
        tick()
    }

    #if DEBUG
    func applicationDidBecomeActive(_ note: Notification) {
        curtain.screensChanged()
        curtain.updateCursor()
    }

    func applicationDidResignActive(_ note: Notification) {
        curtain.updateCursor()
    }
    #endif

    func applicationWillTerminate(_ note: Notification) {
        curtain.drop(by: "app terminating")
    }

    /// Rider R-4: a local monitor sees keyDown and keyUp before the key
    /// window. While the curtain is up it feeds the detector and returns
    /// nil, so the window override never sees the same event. One path
    /// per event: the monitor when it is installed, else the override.
    private func installKeyMonitor() {
        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .keyUp]) { [weak self] event in
            guard let self, self.curtain.isUp else { return event }
            #if DEBUG
            if CurtainWindow.isDebugQuit(event) {
                log("debug quit shortcut: terminating")
                NSApplication.shared.terminate(nil)
                return nil
            }
            #endif
            self.handleChord(CurtainWindow.chordEvent(from: event), from: .windowMonitor)
            return nil
        }
        if keyMonitor == nil {
            log("local key monitor unavailable: the window override feeds the chord")
        }
    }

    /// The tick `Timer` on `RunLoop.main` in `.common` mode. Its closure
    /// calls `MainActor.assumeIsolated` and nothing else (design 6).
    private func startTimer(seconds: Double) {
        timer?.invalidate()
        let next = Timer(timeInterval: seconds, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
        RunLoop.main.add(next, forMode: .common)
        timer = next
    }

    /// One tick, in the order of design section 5.4, "Tick".
    func tick() {
        let fresh = store.read()
        if fresh.tickSeconds != config.tickSeconds {
            log("tick timer replaced: \(config.tickSeconds) s to \(fresh.tickSeconds) s")
            startTimer(seconds: fresh.tickSeconds)
        }
        config = fresh
        detector.keyCode = config.chordKeyCode
        detector.modifiers = config.chordModifiers
        detector.holdSeconds = config.chordHoldSeconds

        let now = Schedule.minutesPastMidnight(Date(), calendar: .current)
        let awake = Schedule.awake(now: now, wake: config.wake, bed: config.bedtime)
        lastAwake = awake
        let uptime = ProcessInfo.processInfo.systemUptime
        let idleSeconds = Idle.effectiveIdle(
            hidIdle: IdleMonitor.idleSeconds(),
            sinceDrop: droppedAt.map { uptime - $0 })
        let idle = Idle.shouldRaise(idleSeconds: idleSeconds, threshold: config.idleThresholdSeconds)
        let state = ReconcileState(
            awake: awake, idle: idle,
            curtainUp: curtain.isUp, assertionHeld: power.assertionHeld)
        let actions = Reconcile.decide(state)
        if actions.contains(.raiseCurtain) {
            curtain.raise()
        }
        if actions.contains(.holdAssertion) {
            power.holdAssertion()
            power.lightPanel()
        }
        if actions.contains(.releaseAssertion) { power.releaseAssertion() }
        if actions.contains(.displaySleepNow) { power.displaySleepNow() }
        #if !DEBUG
        if curtain.isUp && !NSApplication.shared.isActive {
            curtain.raise()
        }
        #endif
        apply(detector.poll(now: uptime), from: .tickPoll)
        #if !DEBUG
        if curtain.isUp {
            tap.install()
        } else if tap.isInstalled {
            tap.uninstall()
            log("tap uninstalled: curtain is down")
        }
        #endif
    }

    /// Both feeds call this: the window feed (dispatch 2) and the tap
    /// feed (dispatch 3). One detector, two feeds. While the tap is
    /// installed it deletes every event before the window sees it, so
    /// the window feed is silent and no gate is needed.
    func handleChord(_ event: ChordEvent, from feed: ChordFeed) {
        apply(detector.feed(event), from: feed)
    }

    /// The `.fired` handling of design section 5.4: drop, uninstall the
    /// tap, reset, and record the drop as activity.
    private func apply(_ verdict: ChordVerdict, from feed: ChordFeed) {
        guard verdict == .fired else { return }
        curtain.drop(by: feed.rawValue)
        #if !DEBUG
        tap.uninstall()
        #endif
        detector.reset()
        droppedAt = ProcessInfo.processInfo.systemUptime
    }

    /// Design section 5.4, "Wake": tick at once, then light the panel
    /// when the schedule says awake.
    private func didWake() {
        log("wake notification")
        tick()
        if lastAwake {
            power.lightPanel()
        }
    }
}
