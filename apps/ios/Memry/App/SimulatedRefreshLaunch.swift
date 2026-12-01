#if DEBUG
import UIKit

// #4936. `-MEMRY_SIMULATE_REFRESH YES`, Debug builds only. `BGTaskScheduler`
// is not available on the simulator (#4933), so this stands in for iOS
// launching a terminated app for `com.memry.app.sync.refresh`: no scene opens
// the vault, and once the app is in the background one wake runs, as the
// system's task would, under a background task that keeps the process alive.

@MainActor
enum SimulatedRefreshLaunch {
    static let isOn = UserDefaults.standard.bool(forKey: "MEMRY_SIMULATE_REFRESH")
    private static var started = false

    static func start() {
        NotificationCenter.default.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
        ) { _ in
            MainActor.assumeIsolated {
                guard !started else { return }
                started = true
                Log.sync.notice("a simulated background refresh launch started")
                CalendarBackgroundRefresh.shared.run(SimulatedRefreshTask())
            }
        }
    }
}

/// Completes like a `BGTask`; its expiry is the background task's.
private final class SimulatedRefreshTask: BackgroundTaskRun, @unchecked Sendable {
    var expirationHandler: (() -> Void)?
    private var hold = UIBackgroundTaskIdentifier.invalid

    @MainActor
    init() {
        hold = UIApplication.shared.beginBackgroundTask(withName: "simulated-refresh") { [weak self] in
            self?.expirationHandler?()
        }
    }

    func setTaskCompleted(success: Bool) {
        Log.sync.notice(success ? "a simulated background refresh completed" : "a simulated background refresh expired")
        let hold = hold
        MainActor.assumeIsolated { UIApplication.shared.endBackgroundTask(hold) }
    }
}
#endif
