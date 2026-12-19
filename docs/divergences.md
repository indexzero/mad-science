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
| D7 | inline emphasis inside a sentence (`strong` with an id) | node boundaries | one `AXStaticText` holding the whole sentence | three nodes: the text before, a node for the `strong`, the text inside it | None for reading: the words are the same. A client that looks an element up by its id finds the `strong` only in Chrome. | Recorded. The matrix falls back to the page's status region where an asserted element has no node of its own. |
| D8 | `form` with no accessible name | landmark | exposed as a form landmark (`AXLandmarkForm`) | not a landmark | A Safari VoiceOver user meets an extra, unnamed form landmark. | Recorded. Naming the form, or not using one, removes it. |
| D9 | live sportsbook, bet-slip header button | descendants | the button holds its own label only | the button's subtree also holds the site's permanent, zero-height confirm dialog and its two buttons | In Chrome an assistive client can reach a "confirm" dialog's controls inside a collapsed header, with nothing on screen. In Safari it cannot. | Recorded. The probe's policy reads a control's whole subtree, so it refuses the header in Chrome and allows it in Safari (`var/policy/judge-*.json`). Nothing planned needs the header. |
| D10 | clickable `div` with no role (broken fixture pages) | whether the control exists | not a node at all. Its text is exposed as a pressable `AXStaticText` with no identity; an icon-only one, having no text, is absent from the tree | an unnamed `AXGroup` that offers `AXPress` | In Safari a VoiceOver user meets loose pressable text with nothing to say it is a control, and an icon-only control such as a pop-up's close button cannot be found at all. In Chrome the control exists but has no name and cannot be reached by keyboard. | Recorded (`var/matrix/safari/captures/barrier/`). A repair that gives the element a role makes it a node in both. |
| D11 | a field described by an element that is itself an alert or a status (`aria-describedby` pointing at `role="alert"` or `role="status"`) | the field's description | none: the field exposes no description, whether the target is hidden or shown | the target's text | In Safari a VoiceOver user hears the alert once and then finds a field with nothing tied to it. In Chrome the error stays attached to the field. | Measured on a scratch page in Safari, the shell, and Chrome. In both engines a description pointing at an element with `aria-live` and no role, or at text inside the alert, is exposed. The fixture rule now points at the text inside the alert, and the repaired page passes in the shell. |
| D12 | native `dialog` that opened by itself, after it is closed | where focus is | no element in the page, and not the document, reports focus | the document reports focus | Not yet explained. Seen twice in Safari on the native reference page. | Recorded as an open observation; the repaired page, which returns focus to the heading, passes. |

One thing the development shell does differently from both browsers: the
accessibility hit test at a point stops at the SwiftUI container around its
web view, so the probe, which will not click unless the control itself is
under the pointer, refuses every pointer click there. The shell is driven
through AXPress and the keyboard; the pointer is measured in Safari and
Chrome.

One thing both engines do the same way, which the probe has to allow for: an
HTML table's cells appear two or three times in the accessibility tree, under
their row, under their column, and under the header group. It is the same
element each time. This is how macOS exposes a table, not a divergence.

### How pages are compared

`A11yProbe diff --left <capture> --right <capture>` compares two saved
captures through projection version 3 and lists every difference. The
projection removes only geometry, DOM identifiers and classes, URLs, the two
actions both engines put on every web node, the focused flag (which depends
on which window was in front), and unnamed generic containers. Engines
disagree about which block elements become such containers, a screen reader
announces nothing for one, and the number folded on each side is reported.
Nodes are lined up by DOM identifier, then by role and name, so one extra
node does not turn every later node into a difference.

Native fixture pages, Safari against Chrome (`var/matrix/compare/native/`):

| Page | Nodes, Safari / Chrome | Containers folded | Field differences | Only in Safari | Only in Chrome | Explained by |
|---|---|---|---|---|---|---|
| odds cell | 19 / 21 | 5 / 7 | 0 | 1 | 3 | D7 |
| remove icon | 16 / 18 | 4 / 6 | 0 | 1 | 3 | D7 |
| promo overlay | 8 / 7 | 1 / 3 | 1 | 1 | 0 | D8 |
| market disclosure | 17 / 16 | 3 / 5 | 3 | 1 | 0 | D1 |
| slip tabs | 18 / 18 | 3 / 5 | 2 | 0 | 0 | D5 |

Every difference on these five pages is one of the rows above. Nothing is
left unexplained.

The same five pages, development shell against Safari
(`var/matrix/compare/native-shell-vs-safari/`): equivalent on every page.
Zero field differences, no node on one side only, and identical node counts
(19, 16, 8, 17, 18). On these pages the `WKWebView` shell exposes exactly the
tree Safari exposes, so a repair developed against the shell is a faithful
preview of Safari and still has to be measured separately in Chrome.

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
