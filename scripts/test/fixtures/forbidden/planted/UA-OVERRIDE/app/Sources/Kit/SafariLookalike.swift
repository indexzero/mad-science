import WebKit

enum SafariLookalike {
    static func apply(to webView: WKWebView, configuration: WKWebViewConfiguration) {
        webView.customUserAgent = "Mozilla/5.0 (Macintosh) Version/27.2 Safari/605.1.15"
        configuration.applicationNameForUserAgent = "Version/27.2 Safari/605.1.15"
    }
}
