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
    func update(_ update: EventActivityUpdate) async
    func request(_ request: EventActivityRequest, now: Date) throws
}

struct SystemEventActivities: EventActivityCenter {
    func activities() -> [EventActivityRecord] {
        Activity<EventActivityAttributes>.activities.compactMap { activity in
            let phase: EventActivityRecord.Phase? = switch activity.activityState {
            case .pending: .pending
            case .active, .stale: .shown
            case .ended: .ended
            case .dismissed: nil
            @unknown default: nil
            }
            return phase.map { phase in
                EventActivityRecord(
                    id: activity.id,
                    event: EventActivityEvent(attributes: activity.attributes, state: activity.content.state),
                    phase: phase
                )
            }
        }
    }

    func end(_ ids: [String]) async {
        for activity in Activity<EventActivityAttributes>.activities where ids.contains(activity.id) {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
    }

    func update(_ update: EventActivityUpdate) async {
        for activity in Activity<EventActivityAttributes>.activities where activity.id == update.id {
            await activity.update(Self.content(update.state))
        }
    }

    private static func content(
        _ state: EventActivityAttributes.ContentState
    ) -> ActivityContent<EventActivityAttributes.ContentState> {
        ActivityContent(state: state, staleDate: state.endAt, relevanceScore: EventActivityRules.relevance(state))
    }

    /// A start in the future is scheduled with the iOS 26 form, whose alert
    /// shows the title and the start time when the system starts it.
    func request(_ request: EventActivityRequest, now: Date) throws {
        let state = request.event.state
        let content = Self.content(state)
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
    /// A background run may end and update activities, never request one:
    /// ActivityKit refuses it outside the foreground.
    private let mayRequest: Bool
    /// Asks for a background refresh at the next event's lead time, so the
    /// running event's activity is handed over near it.
    private let wake: @MainActor (Date?) -> Void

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
        files: WidgetSnapshotStore = .shared,
        mayRequest: Bool = true,
        wake: @escaping @MainActor (Date?) -> Void = { CalendarBackgroundRefresh.shared.wake(at: $0) }
    ) {
        self.mayRequest = mayRequest
        self.wake = wake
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

    /// This vault's reconcile for a background refresh while the vault is
    /// open: it ends and updates activities and requests none. Nil once the
    /// vault's views went away.
    func background(
        center: any EventActivityCenter,
        settings: @escaping @MainActor () -> EventActivitySettings,
        wake: @escaping @MainActor (Date?) -> Void
    ) -> EventActivityReconciler? {
        guard !isRetired else { return nil }
        return EventActivityReconciler(
            read: read, center: center, settings: settings, device: device, now: now, files: files,
            mayRequest: false, wake: wake
        )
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
        let current = { !self.isRetired && self.files.generation == generation }
        guard current() else { return }
        let plan = EventActivityRules.plan(
            now: now, settings: settings, today: today, activities: center.activities(), replacePending: replacePending
        )
        wake(plan.wake)
        await perform(plan, now: now, current: current)
    }

    /// `current`: no clear and no retire since the run began. An activity a
    /// request replaces ends after that request, never before it.
    private func perform(_ plan: EventActivityPlan, now: Date, current: () -> Bool) async {
        if !plan.end.isEmpty { await center.end(plan.end) }
        guard current() else { return }
        for update in plan.updates { await center.update(update) }
        guard mayRequest else { return }
        for request in plan.requests {
            guard current() else { return }
            do {
                try center.request(request, now: now)
            } catch {
                // In the background, or at the system's limit of activities.
                Log.interface.notice("a live activity was not requested", .code(ErrorMapping.userFacing(error).code))
                return
            }
            if !request.replaces.isEmpty { await center.end(request.replaces) }
        }
    }
}
