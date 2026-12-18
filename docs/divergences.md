# Divergences

Measured differences between hosts. Raw evidence stays separate per browser
and is never pooled. A difference is either fixed or listed here with its
impact on a keyboard or VoiceOver user.

## Safari and Chrome accessibility trees

None measured yet. Rows are added from the raw captures at gates G1 and G5.

| Fixture or page | Field | Safari/WebKit | Chrome/Blink | User impact | Disposition |
|---|---|---|---|---|---|

Candidates to check, from published guidance and not yet measured here:

- Safari drops list semantics from `ul` and `ol` styled with
  `list-style: none` outside `nav`.
- Some browsers expose `summary` as a button and strip the roles of its
  children.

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
