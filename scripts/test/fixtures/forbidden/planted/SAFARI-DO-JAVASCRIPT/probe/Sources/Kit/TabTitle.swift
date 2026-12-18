import Foundation

enum TabTitle {
    static let source = """
    tell application "Safari"
      do JavaScript "document.title" in current tab of front window
    end tell
    """
}
