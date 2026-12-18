import WebKit

/// Builds the one `WKWebView` the development shell uses.
///
/// The fixer runs only in the named content world. The page world is never
/// injected into, and the user agent is left as WebKit sets it.
@MainActor
public enum WebViewFactory {
    public static let contentWorldName = "a11y-fixer"
    public static let messageHandlerName = "fixer"

    public static var contentWorld: WKContentWorld {
        WKContentWorld.world(name: contentWorldName)
    }

    public static func makeConfiguration(
        bundle: FixerBundle?,
        messageHandler: WKScriptMessageHandler
    ) -> WKWebViewConfiguration {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        let controller = configuration.userContentController
        // Reachable only from the named world, so page scripts cannot call it.
        controller.add(messageHandler, contentWorld: contentWorld, name: messageHandlerName)
        install(bundle: bundle, into: controller)
        return configuration
    }

    /// Replaces every injected script with the current build's scripts. Call
    /// before a load so a rebuilt core or edited rules take effect.
    public static func install(bundle: FixerBundle?, into controller: WKUserContentController) {
        controller.removeAllUserScripts()
        guard let bundle else { return }
        for script in userScripts(for: bundle) {
            controller.addUserScript(script)
        }
    }

    public static func userScripts(for bundle: FixerBundle) -> [WKUserScript] {
        let world = contentWorld
        var scripts = [
            WKUserScript(
                source: bundle.bootstrapSource,
                injectionTime: .atDocumentStart,
                forMainFrameOnly: false,
                in: world),
            WKUserScript(
                source: bundle.coreSource,
                injectionTime: .atDocumentStart,
                forMainFrameOnly: false,
                in: world),
        ]
        for script in bundle.userScripts {
            scripts.append(
                WKUserScript(
                    source: script.source,
                    injectionTime: script.runAt == .documentStart ? .atDocumentStart : .atDocumentEnd,
                    forMainFrameOnly: true,
                    in: world))
        }
        return scripts
    }

    public static func makeWebView(configuration: WKWebViewConfiguration) -> WKWebView {
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.allowsBackForwardNavigationGestures = true
        #if DEBUG
        webView.isInspectable = true
        #endif
        return webView
    }
}
