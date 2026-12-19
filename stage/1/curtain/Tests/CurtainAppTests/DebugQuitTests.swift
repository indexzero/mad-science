#if DEBUG
import AppKit
import Testing
@testable import curtain

@MainActor
@Test func debugQuitShortcuts() throws {
    func matches(_ key: UInt16, _ text: String, _ modifiers: NSEvent.ModifierFlags,
                 type: NSEvent.EventType = .keyDown) throws -> Bool {
        let event = try #require(NSEvent.keyEvent(
            with: type, location: .zero, modifierFlags: modifiers, timestamp: 0,
            windowNumber: 0, context: nil, characters: text, charactersIgnoringModifiers: text,
            isARepeat: false, keyCode: key))
        return CurtainWindow.isDebugQuit(event)
    }

    #expect(try matches(53, "\u{1b}", []))
    #expect(try matches(12, "q", [.command]))
    #expect(try !matches(53, "\u{1b}", [.command, .option]))
    #expect(try !matches(53, "\u{1b}", [], type: .keyUp))
    #expect(try !matches(12, "q", []))
}
#endif
