import Combine
import Foundation
import MemryCore
import Observation

// TP030. The one model every task screen reads: the vault's tasks, projects,
// saved filters and settings, the current page query and its answer, and the
// last undoable change.
//
// **All logic is the core's** (D5). The store holds UI state and hands every
// decision — which tasks a tab shows, how a filter narrows, what completing a
// repeating task produces — to `Tasks`, whose rules are pinned by vectors.
//
// **Writes then sync.** A write is durable locally when the core answers; the
// store refreshes from the core (never patches its own copy), keeps the change
// for Undo, then runs one pull-then-push pass so the edit reaches desktop.
// A failed sync is reported, not retried in a loop: the outbox keeps the row.
//
// Feature screens add operations in `TasksStore+<Feature>.swift` extensions
// built on ``perform(_:_:)``, so no two screens edit this file.

/// A question a screen asks before it writes (e.g. "complete the subtasks
/// too?"). Raised by a store extension, answered by the block that owns the
/// case (subtasks: TP046, repeating: TP045).
enum TasksPrompt: Equatable, Sendable, Identifiable {
    case completeParent(taskId: String)
    case allSubtasksDone(parentId: String)
    case deleteParent(taskId: String)
    case stopRepeating(taskId: String)
    case editRepeating(taskId: String)

    var id: String {
        switch self {
        case let .completeParent(id): "completeParent-\(id)"
        case let .allSubtasksDone(id): "allSubtasksDone-\(id)"
        case let .deleteParent(id): "deleteParent-\(id)"
        case let .stopRepeating(id): "stopRepeating-\(id)"
        case let .editRepeating(id): "editRepeating-\(id)"
        }
    }
}

/// An undoable change with the words its toast shows.
struct TasksUndo: Equatable, Sendable {
    let message: String
    let change: TaskChange
}

@MainActor
@Observable
final class TasksStore {
    // MARK: Data

    private(set) var items: [String: TaskItem] = [:]
    /// Every live task in `position` order.
    private(set) var ordered: [TaskItem] = []
    private(set) var projects: [ProjectItem] = []
    private(set) var projectsById: [String: ProjectItem] = [:]
    private(set) var savedFilters: [SavedFilterItem] = []
    private(set) var settings: TaskSettingsItem?
    private(set) var result: TaskViewResult?
    /// Every live task's place in the tree and the moves it allows (the core's
    /// `Tasks::tree`), by id.
    private(set) var tree: [String: TaskTreeEntry] = [:]
    @ObservationIgnored private(set) var dataVersion: UInt64 = 0
    @ObservationIgnored private(set) var resultVersion: UInt64 = 0
    @ObservationIgnored let listSectionCache = TaskListSectionCache()

    // MARK: State

    var state: TasksViewState {
        didSet {
            guard state != oldValue else { return }
            persist()
            if state.sort != oldValue.sort || state.filters != oldValue.filters { requestWidgetWrite() }
        }
    }

    private(set) var failure: UserFacingError?
    private(set) var isLoading = false
    private(set) var isSyncing = false
    /// The vault this store reads and writes.
    let vaultId: String
    /// Whether `state` came from a saved view state (desktop's
    /// `tasks-view-state`), so the default-view preference must not replace it.
    let restoredState: Bool
    /// The last change a toast may undo.
    var undoable: TasksUndo?
    /// A short confirmation the list shows (e.g. "Task completed!").
    var toast: String?
    /// A dialog a block raised and another answers.
    var prompt: TasksPrompt?
    /// Free-form state a feature block may keep between screens, keyed by
    /// the block (extensions cannot add stored properties).
    var scratch: [String: String] = [:]

    // MARK: Dependencies

    let core: any TasksProtocol
    let notes: (any NotesProtocol)?
    private let executor: CoreExecutor
    private let filler: (any VaultFilling)?
    /// Retries missing attachment downloads after each pass (#3261).
    let attachments: AttachmentRedriver?
    /// Where the page keeps its view state and manual orders.
    let defaults: UserDefaults
    private let stateKey: String
    /// The shell's clock and local time zone.
    var clock: @Sendable () -> Date = { Date() }
    var timeZone: @Sendable () -> TimeZone = { .current }
    @ObservationIgnored private var queriedTimeZone: TimeZone?
    @ObservationIgnored private var timeZoneChanges: AnyCancellable?
    /// Calendar `weekStartDay`: 0 Sunday, 1 Monday (desktop's default).
    var weekStartsOn: UInt32 = 1
    /// Asks the open vault's widget writer for a write: the Tasks widget
    /// draws the page's sort, filters and manual order.
    var requestWidgetWrite: @MainActor () -> Void = { WidgetSnapshotWriter.current?.request() }

    init(
        core: any TasksProtocol,
        notes: (any NotesProtocol)? = nil,
        executor: CoreExecutor = .shared,
        filler: (any VaultFilling)?,
        vaultId: String,
        defaults: UserDefaults = .standard
    ) {
        self.core = core
        self.notes = notes
        self.executor = executor
        self.filler = filler
        attachments = filler.map { AttachmentRedriver(filler: $0) }
        self.defaults = defaults
        self.vaultId = vaultId
        stateKey = TasksViewState.key(vaultId: vaultId)
        if let saved = TasksViewState.saved(vaultId: vaultId, defaults: defaults) {
            state = saved
            restoredState = true
        } else {
            state = TasksViewState()
            restoredState = false
        }
        attachments?.requestSync = { [weak self] in self?.scheduleSync() }
        timeZoneChanges = NotificationCenter.default.publisher(for: .NSSystemTimeZoneDidChange)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in Task { await self?.refreshTimeZone() } }
    }

    // MARK: Reading

    /// Everything, then the page query. The first call also applies the
    /// synced default view when no view state was saved.
    func load() async {
        isLoading = true
        defer { isLoading = false }
        let core = core
        let zone = timeZone()
        queriedTimeZone = zone
        let query = TaskListRules.query(state, now: clock(), zone: zone, weekStartsOn: weekStartsOn)
        do {
            var snapshot = try await executor.run { try core.snapshot(query: query) }
            // A vault with no Inbox gets desktop's, so a new task has a project.
            if !snapshot.projects.contains(where: \.isInbox) {
                snapshot = try await executor.run {
                    _ = try core.ensureInbox()
                    return try core.snapshot(query: query)
                }
            }
            apply(snapshot: snapshot, zone: zone)
            failure = nil
        } catch {
            report(error)
        }
    }

    /// Re-reads tasks and the page query (after a write or a sync).
    func refresh() async {
        let core = core
        let zone = timeZone()
        queriedTimeZone = zone
        let query = TaskListRules.query(state, now: clock(), zone: zone, weekStartsOn: weekStartsOn)
        do {
            let snapshot = try await executor.run { try core.snapshot(query: query) }
            apply(snapshot: snapshot, zone: zone)
        } catch {
            report(error)
        }
    }

    private func apply(snapshot: TasksPageSnapshot, zone: TimeZone) {
        apply(tasks: snapshot.tasks, tree: snapshot.tree)
        projects = snapshot.projects
        projectsById = Dictionary(snapshot.projects.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        savedFilters = snapshot.savedFilters
        settings = snapshot.settings
        if zone == timeZone() {
            result = snapshot.view
            resultVersion &+= 1
        }
    }

    /// Asks the core for the current tab/scope/filter/sort.
    func query() async throws {
        let core = core
        let zone = timeZone()
        queriedTimeZone = zone
        let query = TaskListRules.query(state, now: clock(), zone: zone, weekStartsOn: weekStartsOn)
        let answer = try await executor.run { try core.view(query: query) }
        if zone == timeZone() {
            result = answer
            resultVersion &+= 1
        }
    }

    /// Re-query the open list locally; a sync pass need not run or succeed.
    func refreshTimeZone() async {
        guard let queriedTimeZone, queriedTimeZone != timeZone() else { return }
        do { try await query() } catch { report(error) }
    }

    /// Changes the page state and re-queries.
    func update(_ change: (inout TasksViewState) -> Void) async {
        change(&state)
        do { try await query() } catch { report(error) }
    }

    private func apply(tasks: [TaskItem], tree entries: [TaskTreeEntry]) {
        tree = Dictionary(entries.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        ordered = tasks
        items = Dictionary(tasks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        dataVersion &+= 1
    }

    // MARK: Writing

    /// Runs one core write, refreshes, remembers it for Undo, then syncs.
    ///
    /// - Parameter message: the toast; `nil` for an edit that needs none.
    @discardableResult
    func perform(
        _ message: String?,
        _ work: @escaping @Sendable (any TasksProtocol) throws -> TaskChange
    ) async -> TaskChange? {
        let core = core
        do {
            let change = try await executor.run { try work(core) }
            TasksTelemetry.track(change)
            if let message {
                undoable = TasksUndo(message: message, change: change)
                toast = message
            }
            failure = nil
            await refresh()
            scheduleSync()
            return change
        } catch {
            report(error)
            return nil
        }
    }

    /// Runs a core write that returns something other than a change (projects,
    /// filters, settings), then refreshes and syncs.
    @discardableResult
    func run<T: Sendable>(_ work: @escaping @Sendable (any TasksProtocol) throws -> T) async -> T? {
        let core = core
        do {
            let value = try await executor.run { try work(core) }
            failure = nil
            await refresh()
            scheduleSync()
            return value
        } catch {
            report(error)
            return nil
        }
    }

    /// Reads without refreshing or syncing.
    func read<T: Sendable>(_ work: @escaping @Sendable (any TasksProtocol) throws -> T) async -> T? {
        let core = core
        do { return try await executor.run { try work(core) } } catch { report(error); return nil }
    }

    /// Reads note metadata directly by id without refreshing or syncing.
    func readNotes<T: Sendable>(_ work: @escaping @Sendable (any NotesProtocol) throws -> T) async -> T? {
        guard let notes else { return nil }
        do { return try await executor.run { try work(notes) } } catch { report(error); return nil }
    }

    /// Reverts the last undoable change.
    /// Two changes as one undo: `undo` reverts `changed` last-first and
    /// brings back everything in `removed`.
    nonisolated static func merge(_ first: TaskChange?, _ second: TaskChange?) -> TaskChange {
        TaskChange(
            changed: (first?.changed ?? []) + (second?.changed ?? []),
            created: (first?.created ?? []) + (second?.created ?? []),
            deleted: (first?.deleted ?? []) + (second?.deleted ?? []),
            removed: (first?.removed ?? []) + (second?.removed ?? [])
        )
    }

    func undo() async {
        guard let undoable else { return }
        self.undoable = nil
        toast = nil
        let change = undoable.change
        await perform(nil) { try $0.undo(change: change) }
    }

    func settingsChanged(_ updated: TaskSettingsItem) {
        settings = updated
    }

    // MARK: Sync

    private var syncTask: Task<Void, Never>?
    private var syncAgain = false
    /// Finished passes, so a screen showing synced data can re-read after each.
    private(set) var syncPasses = 0
    /// Told when a pass ends (`true` = it reached the server). Settings keeps
    /// "last synced" and re-reads synced settings from it (spec 006).
    var syncFinished: (@MainActor (Bool) -> Void)?

    /// One pull-then-push pass, coalesced: writes in quick succession share it.
    func scheduleSync() {
        guard filler != nil else { return }
        syncTask?.cancel()
        syncTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
            await self?.sync()
        }
    }

    /// Pull then push now (pull-to-refresh, foreground).
    func sync() async {
        guard let filler else { return }
        // A pass already running may have pulled before the change that asked
        // for this one, so run again once it ends rather than drop the ask.
        guard !isSyncing else {
            syncAgain = true
            return
        }
        isSyncing = true
        var reached = false
        do {
            let pass = try await filler.syncNow()
            Log.sync.info("task sync pass pulled", .count(Int(pass.pulled)))
            Log.sync.info("task sync pass pushed", .count(Int(pass.pushed)))
            if pass.rejected > 0 { Log.sync.error("task sync pass rejected", .count(Int(pass.rejected))) }
            if pass.pending > 0 { Log.sync.info("task sync pass left pending", .count(Int(pass.pending))) }
            // #5373: a pass that reached the server answers the last refusal.
            failure = nil
            syncFinished?(true)
            reached = true
        } catch {
            report(error)
            syncFinished?(false)
        }
        await refresh()
        syncPasses += 1
        isSyncing = false
        // Outside the pass: up to 25 downloads must not hold the next pass, or
        // a write made now, back (#4155).
        if reached, let attachments { Task { await attachments.redrive() } }
        if syncAgain {
            syncAgain = false
            scheduleSync()
        }
    }

    // MARK: Clock

    /// The shell's local wall clock, `YYYY-MM-DDTHH:MM:SS`, as every core
    /// calendar question takes it.
    func localNow() -> String {
        TaskDates.localInstant(clock(), zone: timeZone())
    }

    /// Today's `YYYY-MM-DD` in the user's zone.
    func today() -> String {
        TaskDates.key(clock(), zone: timeZone())
    }

    // MARK: Errors

    func report(_ error: any Error) {
        let mapped = ErrorMapping.userFacing(error)
        Log.core.error("a task operation failed", .code(mapped.code))
        if mapped.isUserVisible { failure = mapped }
    }

    func clearFailure() { failure = nil }

    private func persist() {
        if let data = try? JSONEncoder().encode(state) {
            defaults.set(data, forKey: stateKey)
        }
    }
}
