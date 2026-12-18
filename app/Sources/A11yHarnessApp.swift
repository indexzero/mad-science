import SwiftUI

@main
struct A11yHarnessApp: App {
    var body: some Scene {
        WindowGroup {
            Text("A11y Harness")
                .accessibilityAddTraits(.isHeader)
                .frame(minWidth: 800, minHeight: 600)
        }
        .defaultSize(width: 1100, height: 760)
    }
}
