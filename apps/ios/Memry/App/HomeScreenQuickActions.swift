import UIKit

/// The menu a long press on the Home Screen icon shows: the first four of
/// Spotlight's shortcuts (`MemryAppShortcuts`). iOS keeps the items between
/// launches and hands a tapped item's `type` back, so `type` is the
/// `QuickAction` raw value, which never changes.
@MainActor
enum HomeScreenQuickActions {
    static let actions: [QuickAction] = [.capture, .newNote, .journalToday, .newTask]

    static var items: [UIApplicationShortcutItem] {
        actions.map { action in
            UIApplicationShortcutItem(
                type: action.rawValue,
                localizedTitle: action.title,
                localizedSubtitle: nil,
                icon: UIApplicationShortcutIcon(systemImageName: action.symbol),
                userInfo: nil
            )
        }
    }

    /// Opens a tapped item through the link path `onOpenURL` takes. Returns
    /// false for a type no action has, which only an item from a later build
    /// could carry.
    static func open(_ item: UIApplicationShortcutItem) -> Bool {
        guard let action = QuickAction(rawValue: item.type) else {
            Log.app.error("unknown home screen quick action")
            return false
        }
        AppLinks.open(action.link.url)
        return true
    }
}

/// The window scene's delegate, set by `MemryAppDelegate`. SwiftUI still owns
/// the window. A tap that launches the app arrives with the connection
/// options; a tap while it runs arrives in `performActionFor`.
final class MemrySceneDelegate: NSObject, UIWindowSceneDelegate {
    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        if let item = connectionOptions.shortcutItem { _ = HomeScreenQuickActions.open(item) }
    }

    func windowScene(
        _ windowScene: UIWindowScene,
        performActionFor shortcutItem: UIApplicationShortcutItem,
        completionHandler: @escaping (Bool) -> Void
    ) {
        completionHandler(HomeScreenQuickActions.open(shortcutItem))
    }
}
