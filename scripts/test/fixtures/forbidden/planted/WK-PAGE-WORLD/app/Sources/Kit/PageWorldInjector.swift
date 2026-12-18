import WebKit

enum PageWorldInjector {
    static func install(into controller: WKUserContentController, source: String) {
        let script = WKUserScript(
            source: source,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true,
            in: .page)
        controller.addUserScript(script)
    }

    static var world: WKContentWorld { WKContentWorld.page }
}
