# Safari divergences

This ledger contains measured differences between Safari and the WKWebView
harness. It starts with the architectural divergences required by the plan;
baseline checks will add evidence and any machine-specific differences.

| Surface | Expected divergence | Policy |
|---|---|---|
| Cookie and website data | Persistent WKWebView store is separate from Safari's store | Record; do not merge or copy sessions |
| Apple Pay | Unavailable when a web view injects scripts | Record; do not shim |
| Passkeys/WebAuthn | Browser entitlement or associated domains may be required | Record; do not shim |
| Web push | Not available as it is in Safari | Record; do not shim |
| Password autofill | Safari/Keychain UI is absent | Record; do not shim |
| `window.safari` and Safari chrome APIs | May be absent | Record; do not shim |
| WebKit framework source | System WebKit may differ from Safari's staged WebKit | Detect in preflight and measure |
