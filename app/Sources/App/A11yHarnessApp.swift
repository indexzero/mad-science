import A11yHarnessKit
import SwiftUI

@main
struct A11yHarnessApp: App {
    @StateObject private var model: BrowserModel

    init() {
        let arguments = CommandLine.arguments
        let paths = HarnessPaths.resolve(
            arguments: arguments,
            environment: ProcessInfo.processInfo.environment,
            bundleURL: Bundle.main.bundleURL)
        let model = BrowserModel(
            paths: paths,
            userScriptsEnabled: !arguments.contains("--no-userscripts"))
        if let index = arguments.firstIndex(of: "--url"), arguments.indices.contains(index + 1) {
            model.load(arguments[index + 1])
        }
        _model = StateObject(wrappedValue: model)
    }

    var body: some Scene {
        // One window, one tab.
        Window("A11y Harness", id: "browser") {
            BrowserShell(model: model)
                .frame(minWidth: 800, minHeight: 600)
        }
        .defaultSize(width: 1100, height: 760)
        .commands {
            BrowserCommands(model: model)
        }
    }
}

/// Every shell control also has a menu item and a key equivalent, so nothing
/// depends on pointer access or on the system's Tab-navigation setting.
struct BrowserCommands: Commands {
    @ObservedObject var model: BrowserModel

    var body: some Commands {
        CommandMenu("Browser") {
            Button("Open Address") { model.focusAddress() }
                .keyboardShortcut("l", modifiers: .command)
            Divider()
            Button("Back") { model.goBack() }
                .keyboardShortcut("[", modifiers: .command)
                .disabled(!model.canGoBack)
            Button("Forward") { model.goForward() }
                .keyboardShortcut("]", modifiers: .command)
                .disabled(!model.canGoForward)
            Button("Reload") { model.reload() }
                .keyboardShortcut("r", modifiers: .command)
        }
    }
}
