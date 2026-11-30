import BackgroundTasks
import Foundation
import MemryCore

// Spec 007 CL075. Google and CalDAV are polled (desktop's CalDAV interval is
// 15 minutes; Google's push relay reaches only devices with a realtime socket,
// which this shell does not open). While the app is suspended, iOS may wake it
// on `com.memry.app.sync.refresh` (already permitted in Info.plist): one sync
// pass — records, then this device's provider pushes and due pulls, then due
// subscribed feeds. The foreground, pull to refresh and each provider
// screen's Sync now run the same pass.

@MainActor
final class CalendarBackgroundRefresh {
    static let shared = CalendarBackgroundRefresh()
    nonisolated static let identifier = "com.memry.app.sync.refresh"

    /// The open vault's calendar; nil until a vault opens this launch.
    weak var store: CalendarStore?
    /// #4938. The open vault's Live Activity reconciler.
    weak var reconciler: EventActivityReconciler?

    /// #4938. The Live Activity seams of the headless pass.
    private let activities: any EventActivityCenter
    private let activitySettings: @MainActor () -> EventActivitySettings
    /// The next event's lead time while the running event's activity waits
    /// for it: the next wake is asked for no later than then.
    private var handOffAt: Date?

    init(
        activities: any EventActivityCenter = SystemEventActivities(),
        activitySettings: @escaping @MainActor () -> EventActivitySettings = { .current() }
    ) {
        self.activities = activities
        self.activitySettings = activitySettings
    }

    /// Before launch finishes (`BGTaskScheduler` rejects later registrations).
    nonisolated static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
            // Delivered on the main queue (`using: .main`); the task object is
            // only touched there.
            nonisolated(unsafe) let refresh = task as? BGAppRefreshTask
            MainActor.assumeIsolated {
                if let refresh { shared.run(refresh) }
            }
        }
    }

    /// Asks for the next wake; iOS decides when (not before 15 minutes, or
    /// the Live Activity's hand-over time when that comes first).
    func schedule() {
        let request = BGAppRefreshTaskRequest(identifier: Self.identifier)
        request.earliestBeginDate = Self.earliestBegin(now: Date(), handOff: handOffAt)
        do {
            try BGTaskScheduler.shared.submit(request)
        } catch {
            Log.sync.notice("a background calendar refresh could not be scheduled", .code("calendar.bg.schedule"))
        }
    }

    /// #4938. A reconcile set or cleared the Live Activity's hand-over time.
    func wake(at date: Date?) {
        guard date != handOffAt else { return }
        handOffAt = date
        if date != nil { schedule() }
    }

    nonisolated static func earliestBegin(now: Date, handOff: Date?) -> Date {
        let poll = now.addingTimeInterval(15 * 60)
        guard let handOff, handOff > now else { return poll }
        return min(poll, handOff)
    }

    /// One pass over the open vault's calendar. With no vault open in this
    /// launch (a cold background launch), the last vault opens headlessly
    /// through the shell's own opener (#4934) and is let go when the pass
    /// ends; with none to open, the task completes with no pass.
    ///
    /// - Parameter background: the headless open. Production passes the
    ///   process root's; a test passes its own, because `BGTaskScheduler`
    ///   is not available on the simulator.
    @discardableResult
    func run(
        _ task: any BackgroundTaskRun,
        background: @escaping @MainActor () async -> BackgroundVault? = {
            await AppComposition.shared.startup.backgroundVault()
        }
    ) -> Task<Void, Never> {
        schedule()
        let shown = store
        let activities = activities
        let activitySettings = activitySettings
        return Self.drive(task) {
            if let shown {
                await Self.pass(shown)
                // #4938: the vault's activities are reconciled, requesting
                // none, before the task completes. With no reconciler, those
                // of events that are over leave the Lock Screen.
                let reconcile = self.reconciler?.background(
                    center: activities, settings: activitySettings, wake: { self.wake(at: $0) }
                )
                guard let reconcile else { return await EventActivities.endEnded(at: Date()) }
                return await reconcile.request().value
            }
            guard let opened = await background() else { return }
            defer { opened.end() }
            // An expiry during the open already completed the task.
            guard !Task.isCancelled, let store = Self.headless(opened) else { return }
            await Self.pass(store)
            // #4938: no vault scope runs here. Activities of events that
            // ended, changed or went away elsewhere are ended or updated.
            let read = EventActivityReconciler.read(vault: opened.vault, secureStore: opened.secureStore)
            await EventActivityReconciler(
                read: read, center: activities, settings: activitySettings, mayRequest: false,
                wake: { self.wake(at: $0) }
            ).request().value
        }
    }

    private static func pass(_ store: CalendarStore) async {
        Log.sync.info("a background calendar refresh started")
        await store.sync(forceProviders: false)
        _ = await store.refreshFeeds()
    }

    /// The calendar `VaultCalendarScope` builds, over a vault opened with no
    /// screen. No tasks store: a sync pass does not need one.
    private static func headless(_ opened: BackgroundVault) -> CalendarStore? {
        do {
            let calendar = try opened.vault.calendar(store: opened.secureStore)
            return CalendarStore(core: calendar, vaultId: opened.vault.id(), filler: opened.filler, tasks: nil)
        } catch {
            Log.core.error("the calendar could not be opened", .code(ErrorMapping.userFacing(error).code))
            return nil
        }
    }

    /// Runs `pass` for `task` and completes the task once: when the pass
    /// ends, or at expiry, whichever comes first. A cancel does not stop the
    /// pass's network round trips, and iOS may kill an app whose task is
    /// still open when its time runs out (`BGTask.setTaskCompleted`).
    @discardableResult
    static func drive(_ task: BackgroundTaskRun, pass: @escaping @MainActor () async -> Void) -> Task<Void, Never> {
        var completed = false
        let complete = { (success: Bool) in
            guard !completed else { return }
            completed = true
            task.setTaskCompleted(success: success)
        }
        let work = Task { @MainActor in
            await pass()
            complete(!Task.isCancelled)
        }
        task.expirationHandler = {
            Task { @MainActor in
                work.cancel()
                complete(false)
            }
        }
        return work
    }
}
