import Combine
import SwiftUI
import TipKit
import UIKit
import UserNotifications

@main
struct MemryApp: App {
    @UIApplicationDelegateAdaptor(MemryAppDelegate.self) private var appDelegate

    init() {
        // A control's tap (#4937) runs its intent in this process after launch.
        OpenQuickActionIntent.openURL = AppLinks.open
        // A widget checkbox (#4932) runs here (#4935) and is applied at once.
        ToggleTaskIntent.host = { _ = await WidgetActionRoute.live.run() }
    }

    var body: some Scene {
        WindowGroup {
            #if DEBUG
            // A simulated refresh launch (#4936) opens no shell.
            if SimulatedRefreshLaunch.isOn { Color.clear } else { root }
            #else
            root
            #endif
        }
        .commands { MemryCommands() }
    }

    private var root: some View {
        RootView()
            // `memry://...` (#4919). Held until the vault shell exists,
            // which may be after sign-in or unlock.
            .onOpenURL { AppLinks.open($0) }
            // Handoff from another device (#4381), held the same way.
            .onContinueUserActivity(HandoffActivity.type) { HandoffLinks.shared.request($0) }
    }
}

/// Installs the reminder notification delegate before launch finishes, so a
/// tap that launched the app is delivered (TP053, FR-061).
final class MemryAppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        // Read the idiom on main before any background work can ask for it.
        _ = ThisDevice.isPad
        DiagnosticLog.shared.markLaunch(.current())
        CoreDiagnostics.register()
        UNUserNotificationCenter.current().delegate = ReminderNotificationDelegate.shared
        NotificationCategories.register()
        // Before any window: the keys may already float as the app opens (#7371).
        _ = KeyboardDock.shared
        CalendarBackgroundRefresh.register()
        SemanticBackgroundTask.register()
        #if DEBUG
        if SimulatedRefreshLaunch.isOn { SimulatedRefreshLaunch.start() }
        #endif
        TelemetryLaunch.start()
        application.shortcutItems = HomeScreenQuickActions.items
        // No vault is open yet, signed in or out: a clear that failed runs again.
        WidgetSnapshots.retryFailedClear()
        // One-time hints (the Notes "+" hold). A failure only means no tips.
        #if DEBUG
        // UI tests pass `-MEMRY_HIDE_TIPS YES`: a tip's popover takes the
        // next tap, so a test's tap would land on it on a fresh install.
        if UserDefaults.standard.bool(forKey: "MEMRY_HIDE_TIPS") { Tips.hideAllTipsForTesting() }
        // `-MEMRY_RESET_TIPS YES`: the tip test starts from a fresh install's
        // tips, whatever earlier runs earned.
        if UserDefaults.standard.bool(forKey: "MEMRY_RESET_TIPS") {
            do { try Tips.resetDatastore() } catch { Log.core.error("tips could not be reset") }
        }
        #endif
        do {
            try Tips.configure()
        } catch {
            Log.core.error("tips could not be configured")
        }
        return true
    }

    /// Puts `MemrySceneDelegate` on the window scene, which receives the Home
    /// Screen quick actions.
    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        configuration.delegateClass = MemrySceneDelegate.self
        return configuration
    }
}

/// The app root, and **the hub's owner** (T158, spec-defect 92).
///
/// The hub moved here from `AuthStartup` for one reason: the consumer belongs
/// to whatever outlives every screen, and `AuthStartup` is a feature object
/// that documented in a comment that it must not take the stream. Ownership
/// says it instead — `ShellState` holds the `CoreEvents` privately and hands
/// `AuthStartup` an emitter, so no other call site *can* reach `consume()`.
struct RootView: View {
    @Environment(\.scenePhase) private var scenePhase
    private let shell = AppComposition.shared.shell
    private let pathChanged = NotificationCenter.default
        .publisher(for: PathReachability.attachmentPathChanged)
        .receive(on: DispatchQueue.main)

    var body: some View {
        // T147. The scaffold is gone, and so is the `--spike-s3` branch that
        // stood beside it: this is the first build in which the app actually
        // reaches the core. `AppComposition` owns the composition — the
        // executor, the real `Keychain` and the real `URLSessionTransport`
        // behind one `AuthSession` — once per process (#4934), and
        // `AuthRootView` reads it.
        //
        // The router that puts unlock, vaults and notes after sign-in is still
        // phase C1's.
        AuthRootView(startup: AppComposition.shared.startup)
            // Above the content rather than over it: a notice that covered the
            // unlock screen would hide the thing it is asking the user to
            // come back to.
            .safeAreaInset(edge: .top) {
                if let notice = shell.secureStoreNotice {
                    ErrorNotice(error: notice, code: nil)
                        .padding(.horizontal, Tokens.Space.inset)
                        .padding(.top, Tokens.Space.small)
                }
            }
            .calmAnimation(.normal, value: shell.secureStore)
            // **The single `CoreEvents.consume()` call site.** `.task` rather
            // than a `Task {}`: SwiftUI cancels it when this view goes away,
            // so the loop cannot outlive its owner and there is nothing to
            // leak.
            .task { await shell.consume() }
            .environment(\.semanticSearch, shell.semantic)
            .onReceive(pathChanged) { _ in shell.resumeSemanticDownload() }
            .onChange(of: scenePhase, initial: true) { _, phase in
                shell.scenePhaseChanged(to: phase)
                // `.inactive` is a pulled-down Control Center as often as a
                // departure, so only the two ends move telemetry.
                if phase != .inactive { TelemetryLaunch.scenePhaseChanged(active: phase == .active) }
                // Scroll offsets are held in memory; leaving the foreground
                // comes before any kill, so write them now.
                if phase != .active { LaunchSnapshot.shared.flush() }
            }
    }
}
