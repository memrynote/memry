import Foundation
import MemryCore
import Observation

// Spec 007 CL015/CL023. The one model every calendar screen reads.
//
// **All rules are the core's** (goal D2): what a range contains, colours,
// editability, what a write emits. The store holds view state and a small
// cache of loaded windows, so paging back to a window already loaded draws at
// once and refreshes behind it (goal "Performance").
//
// **Writes then sync.** A write is durable when the core answers; the store
// re-reads every cached window from the core (never patches its copy), then
// runs one debounced pull-then-push pass so desktop sees it.

/// A confirmation with an optional Undo (artboard 16).
struct CalendarToast: Equatable {
    let id = UUID()
    let message: String
    let undo: (@MainActor () async -> Void)?
    static func == (lhs: CalendarToast, rhs: CalendarToast) -> Bool { lhs.id == rhs.id }
}

/// One loaded range.
struct CalendarWindow: Hashable, Sendable {
    let startAt: String
    let endAt: String
}

@MainActor
@Observable
final class CalendarStore {
    // MARK: Data

    private(set) var windows: [CalendarWindow: [CalendarItem]] = [:] {
        didSet { renderCache.invalidateWindows() }
    }
    private(set) var sources: [CalendarSourceRecord] = [] {
        didSet { renderCache.invalidateSources() }
    }
    private(set) var weekStartsOn = 1
    private(set) var showNotesOnCalendar = false
    private(set) var defaultEventReminderMinutes: Int?
    private(set) var notifyExternalEvents = false
    private(set) var hasLoaded = false
    private(set) var loading: Set<CalendarWindow> = []
    /// Bumped each time every cached window was re-read: after a load, a
    /// write and a sync pass. The Live Activity reconciles on it.
    private(set) var refreshes = 0

    // MARK: State

    var state: CalendarViewState {
        didSet { if state != oldValue { state.save(vaultId: vaultId) } }
    }
    var toast: CalendarToast?
    private(set) var failure: UserFacingError?
    private(set) var isSyncing = false
    /// When this device last pulled Google and CalDAV calendars.
    var providerPullAt: Date?
    /// Bumped when an item sheet should open (search, deep link, create).
    var focus: CalendarFocus?

    // MARK: Dependencies

    let core: any VaultCalendarProtocol
    let vaultId: String
    let filler: (any VaultFilling)?
    /// Task writes (complete, reschedule) and the timeline's task list.
    let tasks: TasksStore?
    private let executor: CoreExecutor
    var clock: @Sendable () -> Date = { Date() }
    private var windowOrder: [CalendarWindow] = []
    private let windowLimit = 6
    @ObservationIgnored let renderCache = CalendarRenderCache()

    init(
        core: any VaultCalendarProtocol,
        vaultId: String,
        filler: (any VaultFilling)?,
        tasks: TasksStore?,
        executor: CoreExecutor = .shared
    ) {
        self.core = core
        self.vaultId = vaultId
        self.filler = filler
        self.tasks = tasks
        self.executor = executor
        state = CalendarViewState.load(vaultId: vaultId)
    }

    // MARK: Derived

    var today: String { CalendarDates.key(clock()) }
    var anchor: String { state.anchorDate ?? today }
    var nowMs: Int64 { Int64(clock().timeIntervalSince1970 * 1000) }

    /// Imported calendars the filter sheet lists (`kind 'calendar'`, not managed).
    var importedSources: [CalendarSourceRecord] { Self.importedSources(sources) }

    var selectedImportedSourceIds: [String] { Self.selectedImportedSourceIds(state, sources: sources) }

    /// `filterItems` (`pages/calendar.tsx`).
    func visible(_ items: [CalendarItem]) -> [CalendarItem] {
        Self.visible(items, state: state, sources: sources)
    }

    nonisolated static func importedSources(_ sources: [CalendarSourceRecord]) -> [CalendarSourceRecord] {
        sources.filter { $0.kind == "calendar" && !$0.isMemryManaged }
    }

    nonisolated static func selectedImportedSourceIds(
        _ state: CalendarViewState, sources: [CalendarSourceRecord]
    ) -> [String] {
        CalendarSourceSelection.selected(
            stored: state.importedSourceIds,
            sources: importedSources(sources).map { .init(id: $0.id, isSelected: $0.isSelected) }
        )
    }

    /// The items the user's type and source switches show. The Up Next
    /// widget's exporter applies it too, off the main actor.
    nonisolated static func visible(
        _ items: [CalendarItem], state: CalendarViewState, sources: [CalendarSourceRecord]
    ) -> [CalendarItem] {
        let types = Set(state.visualTypes.map(\.rawValue))
        let selected = Set(selectedImportedSourceIds(state, sources: sources))
        return items.filter { item in
            guard types.contains(item.visualType),
                  state.matches(projects: item.projectIds, tags: item.tags) else { return false }
            let imported = item.source.provider != nil && !item.source.isMemryManaged
            if imported {
                guard state.showImportedCalendars else { return false }
                // This iPhone's calendars have no synced source row; their
                // own switches (artboard 31) already chose them.
                if item.source.provider == "apple-eventkit" { return true }
                return item.source.calendarSourceId.map(selected.contains) ?? true
            }
            return state.showMemryItems
        }
    }

    func items(in window: CalendarWindow) -> [CalendarItem] {
        renderCache.visibleItems(window: window, raw: windows[window] ?? [], state: state, sources: sources)
    }

    // MARK: Reading

    func load() async {
        await refreshSources()
        await refreshAllWindows()
        hasLoaded = true
        // Subscribed feeds whose refresh time passed (CL073); each fetch
        // re-reads the windows it changed.
        Task { await refreshFeeds() }
    }

    /// Loads a window unless it is cached; paging back to a cached one only
    /// marks it recent (a sync pass or a write refreshes every cached window).
    func ensure(_ window: CalendarWindow) async {
        if windows[window] == nil { await fetch(window) } else { touch(window) }
    }

    func fetch(_ window: CalendarWindow) async {
        let core = core
        let request = rangeRequest(window)
        let zone = zone(for: window)
        loading.insert(window)
        defer { loading.remove(window) }
        do {
            let items = try await executor.run { try core.rangeWithTaskOccurrences(request: request, zone: zone) }
            // This iPhone's calendars join here, never through the core (D4).
            let local = CalendarEventKitStore.shared.items(
                from: CalendarDates.date(window.startAt) ?? clock(),
                to: CalendarDates.date(window.endAt) ?? clock(),
                zone: zone.identifier,
                synced: sources
            )
            let unique = try await Self.merged(items, local: annotated(local))
            windows[window] = unique
            Log.core.debug("a calendar window was read", .count(unique.count))
            touch(window)
            failure = nil
        } catch {
            report(error)
        }
    }

    /// Merge native and device items, keeping one row per projection.
    nonisolated static func merged(_ items: [CalendarItem], local: [CalendarItem]) -> [CalendarItem] {
        let merged = local.isEmpty ? items : (items + local).sorted { $0.startAt < $1.startAt }
        var seen = Set<String>()
        let unique = merged.filter { seen.insert($0.projectionId).inserted }
        if unique.count != merged.count {
            Log.core.fault("calendar range repeated a projection id", .count(merged.count - unique.count))
        }
        return unique
    }

    func refreshAllWindows() async {
        for window in windowOrder { await fetch(window) }
        refreshes += 1
    }

    func refreshSources() async {
        let core = core
        do {
            let loaded = try await executor.run {
                (
                    try core.sources(),
                    try core.setting(path: "calendar.weekStartDay"),
                    try core.setting(path: "calendar.showNotesOnCalendar"),
                    try core.setting(path: "calendar.defaultEventReminderMinutes"),
                    try core.setting(path: "calendar.notifyExternalEvents")
                )
            }
            sources = loaded.0
            weekStartsOn = Self.weekStartsOn(setting: loaded.1)
            showNotesOnCalendar = loaded.2 == "true"
            if let raw = loaded.3, let minutes = Int(raw), minutes >= 0, minutes <= CalendarEventRemindersValue.maxMinutes {
                defaultEventReminderMinutes = minutes
            } else {
                defaultEventReminderMinutes = nil
            }
            notifyExternalEvents = loaded.4 == "true"
        } catch {
            report(error)
        }
    }

    /// `calendar.weekStartDay` as JSON text: 0 for Sunday, 1 (the default)
    /// for anything else. The widget snapshot mirrors it.
    nonisolated static func weekStartsOn(setting json: String?) -> Int {
        json == "\"sunday\"" ? 0 : 1
    }

    func search(_ query: String) async -> [CalendarItem] {
        let core = core, now = clock()
        let year = CalendarDates.calendar.component(.year, from: now)
        let start = CalendarDates.calendar.date(from: DateComponents(year: year - 2, month: 1, day: 1)) ?? now
        let end = CalendarDates.calendar.date(from: DateComponents(year: year + 3, month: 1, day: 1)) ?? now
        let window = CalendarWindow(startAt: CalendarDates.iso(start), endAt: CalendarDates.iso(end))
        let request = rangeRequest(window, includeUnselected: true)
        let zone = zone(for: window)
        let nowMs = nowMs
        let results = await read { try core.search(query: query, request: request, zone: zone, nowMs: nowMs) } ?? []
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !term.isEmpty else { return [] }
        let local = CalendarEventKitStore.shared.items(from: start, to: end, zone: zone.identifier, synced: sources)
            .filter { $0.title.localizedCaseInsensitiveContains(term) || $0.descriptionPreview?.localizedCaseInsensitiveContains(term) == true }
        do {
            let matches = try await visible(results + annotated(local))
            let nearest = matches.sorted { abs($0.startDate.timeIntervalSince(now)) < abs($1.startDate.timeIntervalSince(now)) }
            return Array(nearest.prefix(20))
        } catch {
            report(error)
            return Array(visible(results).prefix(20))
        }
    }

    private func annotated(_ items: [CalendarItem]) async throws -> [CalendarItem] {
        guard !items.isEmpty else { return [] }
        let core = core
        let ids = CalendarEventKitStore.shared.annotationIds
        return try await executor.run { try CalendarEventKitStore.annotated(items, ids: ids, core: core) }
    }

    func rangeRequest(
        _ window: CalendarWindow, includeUnselected: Bool = true
    ) -> CalendarRangeRequest {
        Self.rangeRequest(
            window, state: state, showNotesOnCalendar: showNotesOnCalendar, includeUnselected: includeUnselected
        )
    }

    nonisolated static func rangeRequest(
        _ window: CalendarWindow, state: CalendarViewState, showNotesOnCalendar: Bool, includeUnselected: Bool = true
    ) -> CalendarRangeRequest {
        // Desktop's page asks with `includeUnselectedSources: true` and filters
        // by its own selection (`filterItems`).
        CalendarRangeRequest(
            startAt: window.startAt,
            endAt: window.endAt,
            includeUnselectedSources: includeUnselected,
            enabledPropertyNames: state.calendarProperties,
            showNotesByCreated: showNotesOnCalendar
        )
    }

    private func zone(for window: CalendarWindow) -> CalendarZone {
        CalendarDates.zone(
            from: CalendarDates.date(window.startAt) ?? clock(),
            to: CalendarDates.date(window.endAt) ?? clock()
        )
    }

    private func touch(_ window: CalendarWindow) {
        windowOrder.removeAll { $0 == window }
        windowOrder.append(window)
        while windowOrder.count > windowLimit {
            windows[windowOrder.removeFirst()] = nil
        }
    }

    // MARK: Core access

    func read<T: Sendable>(_ work: @escaping @Sendable () throws -> T) async -> T? {
        do {
            return try await executor.run(work)
        } catch {
            report(error)
            return nil
        }
    }

    /// A write, then every cached window and the sources re-read, then a sync.
    @discardableResult
    func write<T: Sendable>(_ work: @escaping @Sendable (any VaultCalendarProtocol) throws -> T) async -> T? {
        let core = core
        do {
            let value = try await executor.run { try work(core) }
            failure = nil
            await refreshSources()
            await refreshAllWindows()
            ReminderScheduler.shared.scheduleRefill()
            scheduleSync()
            return value
        } catch {
            report(error)
            return nil
        }
    }

    func showToast(_ message: String, undo: (@MainActor () async -> Void)? = nil) {
        toast = CalendarToast(message: message, undo: undo)
    }

    // MARK: Sync

    private var syncTask: Task<Void, Never>?

    func scheduleSync() {
        guard filler != nil else { return }
        syncTask?.cancel()
        syncTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
            await self?.sync(forceProviders: false)
        }
    }

    /// Pull then push now. Pull to refresh and the filter sheet's refresh
    /// also pull Google and CalDAV past their 15-minute throttle.
    func sync(forceProviders: Bool = true) async {
        guard let filler, !isSyncing else { return }
        isSyncing = true
        defer { isSyncing = false }
        do {
            let pass = try await filler.syncNow()
            Log.sync.info("calendar sync pass pulled", .count(Int(pass.pulled)))
            Log.sync.info("calendar sync pass pushed", .count(Int(pass.pushed)))
            // #5373: a pass that reached the server answers the last refusal.
            // Before the providers, so their own failures still show.
            failure = nil
            // Google and CalDAV (CL070-CL075): this device's pushes and the
            // pulls, then one more pass for the bindings and mirror rows they
            // wrote.
            await refreshSources()
            await syncProviders(force: forceProviders)
            _ = try await filler.syncNow()
        } catch {
            report(error)
        }
        await refreshSources()
        await refreshAllWindows()
        ReminderScheduler.shared.scheduleRefill()
    }

    // MARK: Errors

    func report(_ error: any Error) {
        let mapped = ErrorMapping.userFacing(error)
        Log.core.error("a calendar operation failed", .code(mapped.code))
        if mapped.isUserVisible { failure = mapped }
    }

    func fail(_ error: UserFacingError) { failure = error }
    func clearFailure() { failure = nil }
}

/// An item sheet to open (search result, deep link, a created event).
struct CalendarFocus: Equatable, Identifiable {
    let id = UUID()
    let date: String
    let projectionId: String?
    let sourceType: String?
    let sourceId: String?
}
