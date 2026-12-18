import SwiftUI
import WebKit

// Near misses that must pass. Never WKContentWorld.page, never
// customUserAgent, never URLProtocol: this comment only names them.
enum NamedWorld {
    static let world = WKContentWorld.world(name: "a11y-fixer")

    static func install(_ webView: WKWebView, handler: WKScriptMessageHandler, source: String) {
        let controller = webView.configuration.userContentController
        controller.add(handler, contentWorld: world, name: "fixer")
        controller.addUserScript(
            WKUserScript(
                source: source,
                injectionTime: .atDocumentStart,
                forMainFrameOnly: false,
                in: world))
        webView.evaluateJavaScript("document.title", in: nil, in: world) { _ in }
    }

    static func identifier() -> some View {
        Text("Page").accessibilityIdentifier("shell.page")
    }

    static func evaluate(_ policy: String) -> Bool { !policy.isEmpty }
}
