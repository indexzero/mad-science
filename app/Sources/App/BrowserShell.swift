import A11yHarnessKit
import SwiftUI
import WebKit

/// The shell chrome: address field, back, forward, reload, the page, and a
/// quiet diagnostics disclosure. Nothing here is modal and nothing takes
/// focus on its own.
struct BrowserShell: View {
    @ObservedObject var model: BrowserModel
    @FocusState private var addressFocused: Bool
    @AppStorage("diagnosticsExpanded") private var diagnosticsExpanded = false

    var body: some View {
        VStack(spacing: 0) {
            toolbar
            Divider()
            if !model.notice.isEmpty {
                Text(model.notice)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .accessibilityIdentifier("shell.notice")
                Divider()
            }
            WebViewContainer(webView: model.webView)
                .accessibilityIdentifier("shell.page")
            Divider()
            diagnostics
        }
        .onChange(of: model.addressFocusRequests) { _, _ in
            addressFocused = true
        }
    }

    private var toolbar: some View {
        HStack(spacing: 8) {
            Button {
                model.goBack()
            } label: {
                Label("Back", systemImage: "chevron.backward")
            }
            .labelStyle(.iconOnly)
            .help("Back")
            .disabled(!model.canGoBack)
            .accessibilityIdentifier("shell.back")

            Button {
                model.goForward()
            } label: {
                Label("Forward", systemImage: "chevron.forward")
            }
            .labelStyle(.iconOnly)
            .help("Forward")
            .disabled(!model.canGoForward)
            .accessibilityIdentifier("shell.forward")

            Button {
                model.reload()
            } label: {
                Label("Reload", systemImage: "arrow.clockwise")
            }
            .labelStyle(.iconOnly)
            .help("Reload")
            .accessibilityIdentifier("shell.reload")

            TextField("Address", text: $model.addressText)
                .textFieldStyle(.roundedBorder)
                .focused($addressFocused)
                .onSubmit { model.submitAddress() }
                .accessibilityLabel("Address")
                .accessibilityIdentifier("shell.address")

            Button("Go") { model.submitAddress() }
                .help("Open the address")
                .accessibilityIdentifier("shell.go")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }

    private var diagnostics: some View {
        DisclosureGroup("Diagnostics", isExpanded: $diagnosticsExpanded) {
            VStack(alignment: .leading, spacing: 4) {
                diagnosticRow("Rule state", model.ruleState, id: "shell.diagnostics.rules")
                diagnosticRow("Last event", model.lastEvent, id: "shell.diagnostics.lastEvent")
                diagnosticRow("Events", model.eventCounts, id: "shell.diagnostics.counts")
                diagnosticRow(
                    "User scripts",
                    model.userScripts.isEmpty ? "None active." : model.userScripts.joined(separator: ", "),
                    id: "shell.diagnostics.userScripts")
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 4)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .accessibilityIdentifier("shell.diagnostics")
    }

    private func diagnosticRow(_ label: String, _ value: String, id: String) -> some View {
        LabeledContent(label, value: value)
            .textSelection(.enabled)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(id)
    }
}

/// Hosts the model's single `WKWebView`.
struct WebViewContainer: NSViewRepresentable {
    let webView: WKWebView

    func makeNSView(context: Context) -> WKWebView { webView }

    func updateNSView(_ nsView: WKWebView, context: Context) {}
}
