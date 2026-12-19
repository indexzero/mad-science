import Combine
import WebKit

/// State for the one-window, one-tab development shell.
@MainActor
public final class BrowserModel: NSObject, ObservableObject, WKNavigationDelegate {
    @Published public var addressText = ""
    @Published public private(set) var canGoBack = false
    @Published public private(set) var canGoForward = false
    @Published public private(set) var isLoading = false
    @Published public private(set) var pageTitle = ""
    @Published public private(set) var notice = ""
    @Published public private(set) var ruleState = "No rule bundle loaded."
    @Published public private(set) var lastEvent = "No remediation event yet."
    @Published public private(set) var userScripts: [String] = []
    @Published public private(set) var eventCounts = "0 accepted, 0 rejected"
    /// Incremented to ask the view to move keyboard focus to the address field.
    @Published public private(set) var addressFocusRequests = 0

    public let webView: WKWebView
    public let host: FixerHost

    private let paths: HarnessPaths?
    private let userScriptsEnabled: Bool
    private var observations: [NSKeyValueObservation] = []

    public init(paths: HarnessPaths?, userScriptsEnabled: Bool = true) {
        self.paths = paths
        self.userScriptsEnabled = userScriptsEnabled
        let sink = paths.map { TelemetrySink(fileURL: $0.telemetryFile) }
        let host = FixerHost(sink: sink)
        self.host = host
        let bundle = Self.loadBundle(paths: paths, userScriptsEnabled: userScriptsEnabled)
        let configuration = WebViewFactory.makeConfiguration(
            bundle: try? bundle.get(), messageHandler: host)
        self.webView = WebViewFactory.makeWebView(configuration: configuration)
        super.init()

        describe(bundle)
        webView.navigationDelegate = self
        host.onEvent = { [weak self] event in self?.record(event) }
        host.onRejection = { [weak self] _ in self?.refreshCounts() }
        observe()
    }

    // MARK: Commands

    public func load(_ text: String) {
        guard let url = NavigationPolicy.normalizeAddress(text) else {
            notice = "That is not an address the harness can open."
            return
        }
        switch NavigationPolicy.decision(for: url, isMainFrame: true) {
        case .allow:
            notice = ""
            refreshFixer()
            addressText = url.absoluteString
            webView.load(URLRequest(url: url))
        case .cancel(let reason):
            notice = reason
        }
    }

    public func submitAddress() { load(addressText) }

    public func goBack() { if webView.canGoBack { webView.goBack() } }

    public func goForward() { if webView.canGoForward { webView.goForward() } }

    public func reload() {
        refreshFixer()
        webView.reload()
    }

    public func focusAddress() { addressFocusRequests += 1 }

    /// Re-reads the built core, rules, and user scripts from the working tree.
    public func refreshFixer() {
        let bundle = Self.loadBundle(paths: paths, userScriptsEnabled: userScriptsEnabled)
        WebViewFactory.install(
            bundle: try? bundle.get(),
            into: webView.configuration.userContentController)
        describe(bundle)
    }

    // MARK: WKNavigationDelegate

    public func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
    ) {
        let isMainFrame = navigationAction.targetFrame?.isMainFrame ?? true
        switch NavigationPolicy.decision(for: navigationAction.request.url, isMainFrame: isMainFrame) {
        case .allow:
            decisionHandler(.allow)
        case .cancel(let reason):
            if isMainFrame { notice = reason }
            decisionHandler(.cancel)
        }
    }

    public func webView(
        _ webView: WKWebView,
        didFail navigation: WKNavigation!,
        withError error: Error
    ) {
        notice = "The page did not finish loading."
    }

    public func webView(
        _ webView: WKWebView,
        didFailProvisionalNavigation navigation: WKNavigation!,
        withError error: Error
    ) {
        notice = "The page could not be opened."
    }

    // MARK: Private

    private static func loadBundle(
        paths: HarnessPaths?,
        userScriptsEnabled: Bool
    ) -> Result<FixerBundle, FixerBundle.LoadError> {
        guard let paths else { return .failure(.missing("repository root")) }
        do {
            return .success(try FixerBundle.load(paths: paths, includeUserScripts: userScriptsEnabled))
        } catch let error as FixerBundle.LoadError {
            return .failure(error)
        } catch {
            return .failure(.malformed("core/dist"))
        }
    }

    private func describe(_ bundle: Result<FixerBundle, FixerBundle.LoadError>) {
        switch bundle {
        case .success(let bundle):
            ruleState = "\(bundle.ruleCount) rules loaded. Core \(bundle.coreHash.prefix(12)), "
                + "rules \(bundle.rulesHash.prefix(12))."
            userScripts = bundle.userScripts.map { "\($0.id) (\(($0.eventHash ?? $0.hash).prefix(12)))" }
        case .failure(let error):
            userScripts = []
            switch error {
            case .missing(let what):
                ruleState = "No rule bundle loaded: \(what) is missing. Pages load unmodified."
            case .malformed(let what):
                ruleState = "No rule bundle loaded: \(what) is malformed. Pages load unmodified."
            case .hashMismatch(let what):
                ruleState = "No rule bundle loaded: \(what) does not match its recorded hash."
            }
        }
    }

    private func record(_ event: FixerEvent) {
        var text = event.kind.rawValue
        if let ruleId = event.ruleId { text += " \(ruleId)" }
        if let scriptId = event.scriptId { text += " \(scriptId)" }
        if let reason = event.reason { text += ", \(reason.rawValue)" }
        if let attrs = event.attrs, !attrs.isEmpty { text += " (\(attrs.joined(separator: ", ")))" }
        if event.kind != .ready && event.kind != .resource { lastEvent = text }
        refreshCounts()
    }

    private func refreshCounts() {
        eventCounts = "\(host.acceptedCount) accepted, \(host.rejectedCount) rejected"
    }

    private func observe() {
        observations = [
            webView.observe(\.canGoBack, options: [.initial, .new]) { [weak self] view, _ in
                let value = view.canGoBack
                Task { @MainActor in self?.canGoBack = value }
            },
            webView.observe(\.canGoForward, options: [.initial, .new]) { [weak self] view, _ in
                let value = view.canGoForward
                Task { @MainActor in self?.canGoForward = value }
            },
            webView.observe(\.isLoading, options: [.initial, .new]) { [weak self] view, _ in
                let value = view.isLoading
                Task { @MainActor in self?.isLoading = value }
            },
            webView.observe(\.title, options: [.initial, .new]) { [weak self] view, _ in
                let value = view.title ?? ""
                Task { @MainActor in self?.pageTitle = value }
            },
            webView.observe(\.url, options: [.new]) { [weak self] view, _ in
                let value = view.url?.absoluteString
                Task { @MainActor in
                    if let value { self?.addressText = value }
                }
            },
        ]
    }
}
