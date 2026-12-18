import Foundation
import Network
import WebKit

func route(_ store: WKWebsiteDataStore) {
    let endpoint = NWEndpoint.hostPort(host: "127.0.0.1", port: 8080)
    store.proxyConfigurations = [ProxyConfiguration(httpCONNECTProxy: endpoint)]
}
