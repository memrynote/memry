import BackgroundTasks
import Foundation
import MemryCore

// Spec 007 CL075. Google and CalDAV are polled (desktop's CalDAV interval is
// 15 minutes; Google's push relay reaches only devices with a realtime socket,
// which this shell does not open). While the app is suspended, iOS may wake it
// on `com.memry.app.sync.refresh` (already permitted in Info.plist). #4936:
// the wake belongs to the vault, not the Calendar: it is asked for whenever
// the app leaves with a vault that syncs or with the Calendar on (subscribed
// feeds need no account), and runs one `RefreshWake` (sync
// pass, widget outbox, snapshot, Live Activity). The pass is the record sync;
// with the Calendar module on, this device's provider pushes and due pulls,
// then due subscribed feeds, as the foreground, pull to refresh and each
// provider screen's Sync now run it.

@MainActor
final class CalendarBackgroundRefresh {
    static let shared = CalendarBackgroundRefresh()
    nonisolated static let identifier = "com.memry.app.sync.refresh"

    /// The open vault's calendar; nil until a vault opens this launch.
    weak var store: CalendarStore?
    /// #4938. The open vault's Live Activity reconciler.
    weak var reconciler: EventActivityReconciler?
    /// #4936. The open vault's writer and action host; nil while the shell
    /// holds no vault (a cold background launch).
    weak var shell: RefreshShell?

    /// #4938. The Live Activity seams of the headless pass.
    private let activities: any EventActivityCenter
    private let activitySettings: @MainActor () -> EventActivitySettings
    /// #4936. What a cold wake writes the snapshot with.
    private let files: WidgetSnapshotStore
    private let executor: CoreExecutor
    private let exporters: [any WidgetSnapshotExporter]
    private let calendarOn: @MainActor () -> Bool
    /// The next event's lead time while the running event's activity waits
    /// for it: the next wake is asked for no later than then.
    private var handOffAt: Date?

    init(
        activities: any EventActivityCenter = SystemEventActivities(),
        activitySettings: @escaping @MainActor () -> EventActivitySettings = { .current() },
        files: WidgetSnapshotStore = .shared,
        executor: CoreExecutor = .shared,
        exporters: [any WidgetSnapshotExporter] = WidgetSnapshotWriter.exporters,
        calendarOn: @escaping @MainActor () -> Bool = { LocalSettings.shared.isOn(.calendar) }
    ) {
        self.activities = activities
        self.activitySettings = activitySettings
        self.files = files
        self.executor = executor
        self.exporters = exporters
        self.calendarOn = calendarOn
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

    /// Whether the app asks for a wake as it leaves: a vault that syncs, or
    /// the Calendar on, whose feeds a local vault refreshes too.
    nonisolated static func asksForWake(syncs: Bool, calendarOn: Bool) -> Bool {
        syncs || calendarOn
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

    /// One wake over the open vault. With no vault open in this launch (a
    /// cold background launch), the last vault opens headlessly through the
    /// shell's own opener (#4934) and is let go when the wake ends; with none
    /// to open, or one whose first sync has not completed, the task
    /// completes with no pass.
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
        let shell = shell
        let calendar = calendarOn() ? store : nil
        return Self.drive(task) {
            guard let shell else { return await self.coldWake(background) }
            await RefreshWake(
                sync: RefreshWake.pass(filler: shell.filler, calendar: calendar),
                replay: RefreshWake.replay(shell.host, opening: false),
                export: { await shell.writer.write() },
                activities: {
                    // #4938: the vault's activities are reconciled, requesting
                    // none. With no reconciler, those of events that are over
                    // leave the Lock Screen.
                    let reconcile = self.reconciler?.background(
                        center: self.activities, settings: self.activitySettings, wake: { self.wake(at: $0) }
                    )
                    guard let reconcile else { return await self.endEnded(at: Date()) }
                    await reconcile.request().value
                }
            ).run()
        }
    }

    /// The wake over the last vault, opened with no shell. Its writer is fenced
    /// by the snapshot's generation from before the open: a sign-out or a
    /// vault switch during the wake leaves the cleared snapshot alone.
    private func coldWake(_ background: @MainActor () async -> BackgroundVault?) async {
        let generation = files.generation
        guard let opened = await background() else { return }
        // An expiry during the open already completed the task.
        guard !Task.isCancelled else { return opened.end() }
        guard let session = await HeadlessWidgetActions.open(
            opened.vault, filler: opened.filler, secureStore: opened.secureStore, generation: generation,
            release: opened.end, files: files, executor: executor, exporters: exporters
        ) else {
            // The vault is not read before its first sync completes, but an
            // event that is over needs no vault to leave the Lock Screen.
            return await endEnded(at: Date())
        }
        let calendar = calendarOn() ? Self.headless(opened) : nil
        await RefreshWake(
            sync: RefreshWake.pass(filler: opened.filler, calendar: calendar),
            replay: RefreshWake.replay(session.host, opening: true),
            export: { await session.export() },
            activities: {
                // #4938: no vault scope runs here. Activities of events that
                // ended, changed or went away elsewhere are ended or updated.
                let read = EventActivityReconciler.read(vault: opened.vault, secureStore: opened.secureStore)
                await EventActivityReconciler(
                    read: read, center: self.activities, settings: self.activitySettings, files: self.files,
                    mayRequest: false, wake: { self.wake(at: $0) }
                ).request().value
            }
        ).run()
        // A pass sending a replay cut short by expiry runs on and holds the
        // vault until it ends.
        let host = session.host
        Task {
            await host.pushing?.value
            session.end()
        }
    }

    /// #4938. Ends each activity whose event is over. It requests none,
    /// because only a foreground app may.
    private func endEnded(at now: Date) async {
        await activities.end(activities.activities().filter { $0.event.state.endAt <= now }.map(\.id))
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
