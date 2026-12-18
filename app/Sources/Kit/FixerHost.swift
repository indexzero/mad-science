import WebKit

/// Receives fixer events from the named content world, validates each one
/// against the closed schema, and forwards the survivors.
@MainActor
public final class FixerHost: NSObject, WKScriptMessageHandler {
    public var onEvent: ((FixerEvent) -> Void)?
    public var onRejection: ((FixerEventRejection) -> Void)?
    public private(set) var acceptedCount = 0
    public private(set) var rejectedCount = 0

    private let sink: TelemetrySink?

    public init(sink: TelemetrySink?) {
        self.sink = sink
        super.init()
    }

    public func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard message.name == WebViewFactory.messageHandlerName,
              message.world.name == WebViewFactory.contentWorldName
        else {
            reject(.wrongWorld)
            return
        }
        handle(body: message.body, frameOrigin: Self.origin(of: message.frameInfo.securityOrigin))
    }

    /// The validation path, separate from WebKit types so it can be tested
    /// without a web view.
    public func handle(body: Any, frameOrigin: String?) {
        switch FixerEventValidator.validate(body, frameOrigin: frameOrigin) {
        case .success(let event):
            guard event.adapter == nil || event.adapter == "wkwebview" else {
                reject(.unknownValue("adapter"))
                return
            }
            acceptedCount += 1
            sink?.append(event)
            onEvent?(event)
        case .failure(let rejection):
            reject(rejection)
        }
    }

    private func reject(_ rejection: FixerEventRejection) {
        rejectedCount += 1
        onRejection?(rejection)
    }

    static func origin(of securityOrigin: WKSecurityOrigin) -> String? {
        let scheme = securityOrigin.protocol
        let host = securityOrigin.host
        guard !scheme.isEmpty, !host.isEmpty else { return nil }
        let port = securityOrigin.port
        return port == 0 ? "\(scheme)://\(host)" : "\(scheme)://\(host):\(port)"
    }
}
