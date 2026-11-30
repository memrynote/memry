import ActivityKit
import Foundation
import MemryCore

// #4938. Performs what `EventActivityRules` decides: reads today's events the
// way the Up Next widget's file holds them, then ends and requests activities
// through ActivityKit. Runs collapse like the snapshot writer's. The app has
// no server push for an activity (the server never sees a title): every
// change comes from here, while the app runs.

/// The system's Live Activities, behind a seam a test replaces.
@MainActor
protocol EventActivityCenter {
    /// Ours that are pending, active or stale.
    func activities() -> [EventActivityRecord]
    func end(_ ids: [String]) async
    func request(_ request: EventActivityRequest, now: Date) throws
}

struct SystemEventActivities: EventActivityCenter {
    func activities() -> [EventActivityRecord] {
        Activity<EventActivityAttributes>.activities.compactMap { activity in
            switch activity.activityState {
            case .pending, .active, .stale:
                EventActivityRecord(
                    id: activity.id,
                    event: EventActivityEvent(attributes: activity.attributes, state: activity.content.state),
                    isPending: activity.activityState == .pending
                )
            case .ended, .dismissed: nil
            @unknown default: nil
            }
        }
    }

    func end(_ ids: [String]) async {
        for activity in Activity<EventActivityAttributes>.activities where ids.contains(activity.id) {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
    }

    /// A start in the future is scheduled with the iOS 26 form, whose alert
    /// shows the title and the start time when the system starts it.
    func request(_ request: EventActivityRequest, now: Date) throws {
        let state = request.event.state
        let content = ActivityContent(state: state, staleDate: state.endAt)
        let attributes = request.event.attributes
        guard request.start > now else {
            _ = try Activity.request(attributes: attributes, content: content, pushType: nil)
            return
        }
        let alert = AlertConfiguration(
            title: "\(state.title)", body: "\(UpNextCopy.clock(state.startAt))", sound: .default
        )
        _ = try Activity.request(
            attributes: attributes, content: content, pushType: nil, style: .standard,
            alertConfiguration: alert, start: request.start
        )
    }
}

/// Ends activities outside a reconcile.
enum EventActivities {
    /// The vault closed, the account signed out or the snapshot was cleared:
    /// no event title outlives the vault's session on the Lock Screen.
    static func endAll() async {
        for activity in Activity<EventActivityAttributes>.activities {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
    }

    /// A background refresh: ends each activity whose event is over. It
    /// requests none, because only a foreground app may.
    static func endEnded(at now: Date) async {
        for activity in Activity<EventActivityAttributes>.activities where activity.content.state.endAt <= now {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
    }
}

extension EventActivitySettings {
    @MainActor
    static func current(_ local: LocalSettings = .shared) -> EventActivitySettings {
        EventActivitySettings(
            isOn: local.calendarLiveActivity,
            lead: TimeInterval(local.calendarLiveActivityLead * 60),
            allowed: ActivityAuthorizationInfo().areActivitiesEnabled,
            calendarOn: local.isOn(.calendar)
        )
    }
}

@MainActor
final class EventActivityReconciler {
    typealias Read = @Sendable (WidgetDeviceSettings, Date) async throws -> EventActivityToday

    private let read: Read
    private let center: any EventActivityCenter
    private let settings: @MainActor () -> EventActivitySettings
    private let device: @MainActor () -> WidgetDeviceSettings
    private let now: @Sendable () -> Date
    /// Its generation fences a run: a clear since the run began (sign-out,
    /// revocation, vault switch) already ended every activity, and the run
    /// requests none.
    private let files: WidgetSnapshotStore

    private var run: Task<Void, Never>?
    private var requested = false
    private var replacePending = false
    private var isRetired = false

    init(
        read: @escaping Read,
        center: any EventActivityCenter = SystemEventActivities(),
        settings: @escaping @MainActor () -> EventActivitySettings = { .current() },
        device: @escaping @MainActor () -> WidgetDeviceSettings = { .current() },
        now: @escaping @Sendable () -> Date = { Date() },
        files: WidgetSnapshotStore = .shared
    ) {
        self.read = read
        self.center = center
        self.settings = settings
        self.device = device
        self.now = now
        self.files = files
    }

    /// Today's events of `vault`, read as the Up Next exporter builds its
    /// file, in one core job.
    static func read(vault: Vault, secureStore: any SecureStore, executor: CoreExecutor = .shared) -> Read {
        { device, now in
            let context = WidgetExportContext(vault: vault, secureStore: secureStore, device: device, now: now)
            let file = try await executor.run { try CalendarWidgetExporter().build(context) }
            return EventActivityRules.today(in: file, at: now)
        }
    }

    /// Asks for a reconcile. Requests made while one runs collapse into one
    /// more run.
    ///
    /// - Parameter replacePending: the lead time changed.
    @discardableResult
    func request(replacePending: Bool = false) -> Task<Void, Never> {
        requested = true
        self.replacePending = self.replacePending || replacePending
        if let run { return run }
        let task = Task {
            while requested {
                requested = false
                let replace = self.replacePending
                self.replacePending = false
                await runOnce(replacePending: replace)
            }
            run = nil
        }
        run = task
        return task
    }

    /// The vault's views went away: no later run requests an activity.
    func retire() {
        isRetired = true
    }

    private func runOnce(replacePending: Bool) async {
        guard !isRetired else { return }
        let generation = files.generation
        let settings = settings()
        let now = now()
        var today = EventActivityToday.none
        if settings.isActive {
            do {
                today = try await read(device(), now)
            } catch {
                // Unknown events end every activity: a deleted event must not
                // stay on the Lock Screen.
                Log.core.error(
                    "today's events were not read for the live activity", .code(ErrorMapping.userFacing(error).code)
                )
            }
        }
        guard !isRetired, files.generation == generation else { return }
        let plan = EventActivityRules.plan(
            now: now, settings: settings, today: today, activities: center.activities(), replacePending: replacePending
        )
        if !plan.end.isEmpty { await center.end(plan.end) }
        guard let request = plan.request, !isRetired, files.generation == generation else { return }
        do {
            try center.request(request, now: now)
        } catch {
            // In the background, or at the system's limit of activities.
            Log.interface.notice("a live activity was not requested", .code(ErrorMapping.userFacing(error).code))
        }
    }
}
