import WebKit

enum ImplicitWorld {
    static func install(_ webView: WKWebView, handler: WKScriptMessageHandler, source: String) {
        let controller = webView.configuration.userContentController
        controller.addUserScript(
            WKUserScript(
                source: source,
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true))
        controller.add(handler, name: "fixer")
        webView.evaluateJavaScript("document.title") { _, _ in }
    }
}
