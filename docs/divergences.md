# Divergences

Measured differences between hosts. Raw evidence stays separate per browser
and is never pooled. A difference is either fixed or listed here with its
impact on a keyboard or VoiceOver user.

## Safari and Chrome accessibility trees

Measured on 2026-12-18 with Safari 27.2 and Google Chrome 159.0.8154.112 on
macOS 27.2.1. Each row comes from that browser's own capture or matrix
report under `var/`.

| ID | Fixture or page | Field | Safari/WebKit | Chrome/Blink | User impact | Disposition |
|---|---|---|---|---|---|---|
| D1 | native disclosure (`details` / `summary`) | role and actions | `AXDisclosureTriangle`, subrole `AXSummary`; no `AXPress`; `AXExpanded` is not settable | `AXButton` with `AXPress` | In Safari an assistive client has no accessibility action that opens or closes a native `details`. Pointer and keyboard both work. A client that activates only through `AXPress` cannot operate it. | Recorded. The matrix lists the Safari `AXPress` trial on this page as divergence D1, not as a pass. A disclosure repaired as a button with a bound expanded state exposes `AXPress` in both. |
| D2 | any page | `label` element | `AXStaticText` holding the text | unnamed `AXGroup` holding an `AXStaticText` | None found: the field's own accessible name is the same in both. | Recorded. The projection reports it; it is not a defect. |
| D3 | any list | list item bullet | part of the item's text | separate `AXListMarker` node | None found. | Recorded. |
| D4 | clickable element with no role | descendants' actions | static text inside it also offers `AXPress` | only the element itself offers `AXPress` | None found: the press reaches the same handler. | Recorded. |
| D5 | toggle button (`aria-pressed`) | subrole | `AXToggle` | `AXToggleButton` | None: both expose the pressed state. | Recorded. |
| D6 | any page | when the tree exists | always | only after an assistive client asks, and reliably only while the window is visible and not covered | A capture or action taken too early, or in a hidden window, sees a reduced tree in Chrome. | The probe asks once, waits for Chrome's complete mode, and keeps the window in front for a run. |

Candidates to check, from published guidance and not yet measured here:

- Safari drops list semantics from `ul` and `ol` styled with
  `list-style: none` outside `nav`.

## Development shell and Safari

The `WKWebView` shell is a development host, not a stand-in for Safari. These
differences are expected and are recorded, never shimmed.

| Surface | Expected divergence | Policy |
|---|---|---|
| Cookie and website data | The shell's persistent store is separate from Safari's | Record; do not merge or copy sessions |
| User agent | The shell sends WebKit's default user agent, without Safari's version suffix | Record; do not alter |
| Apple Pay | Unavailable when a web view injects scripts | Record; do not shim |
| Passkeys/WebAuthn | Browser entitlement or associated domains may be required | Record; do not shim |
| Web push | Not available as it is in Safari | Record; do not shim |
| Password autofill | Safari/Keychain UI is absent | Record; do not shim |
| `window.safari` and Safari chrome APIs | May be absent | Record; do not shim |
| WebKit framework source | System WebKit may differ from Safari's staged WebKit | Detect in preflight and measure |
