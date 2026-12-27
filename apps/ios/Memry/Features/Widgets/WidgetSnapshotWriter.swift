import Combine
import Foundation
import MemryCore
import WidgetKit

// #4922. The app half of the widget snapshot: one writer per opened vault runs
// every exporter off the main actor, writes through `WidgetSnapshotStore` and
// reloads the widget kinds that read a file that changed. The snapshot is
// written for the extension only; the app never reads it to decide anything.

/// What this device decides for widgets, read on the main actor before a run.
struct WidgetDeviceSettings: Equatable, Sendable {
    var features: WidgetMeta.Features
    /// "Show Content in Widgets". Every exporter leaves out titles and
    /// excerpts when it is off.
    var showContent: Bool

    @MainActor
    static func current(_ local: LocalSettings = .shared) -> WidgetDeviceSettings {
        WidgetDeviceSettings(
            features: WidgetMeta.Features(
                inbox: local.isOn(.inbox),
                journal: local.isOn(.journal),
                tasks: local.isOn(.tasks),
                calendar: local.isOn(.calendar)
            ),
            showContent: local.widgetContent
        )
    }
}

/// What an exporter builds its file from. Each exporter makes its own core
/// handles from the vault, so it never depends on a screen's store.
struct WidgetExportContext: Sendable {
    let vault: Vault
    let secureStore: any SecureStore
    let device: WidgetDeviceSettings
    let now: Date
    var outbox = WidgetOutbox()
    var timeZone: TimeZone = .current
    var installedTaskLists: Set<TaskListSelection> = []
    /// When true, `TasksWidgetExporter` exports only project and saved-filter
    /// lists named in ``installedTaskLists`` (built-in tabs and picker
    /// catalogs are always exported). When false (WidgetKit placements
    /// unavailable), it falls back to exporting the bounded catalog.
    var scopeTaskListsToInstalled = false
    var placed = WidgetPlacements.Placed()
    var knownNotes = WidgetPlacements.Placed()
}

/// Builds one snapshot file.
protocol WidgetSnapshotExporter: Sendable {
    associatedtype File: WidgetSnapshotFile
    /// The widget kinds that read the file.
    var kinds: [String] { get }
    /// Whether the file can hold vault text (titles, excerpts) with the
    /// content switch on.
    var carriesContent: Bool { get }
    func build(_ context: WidgetExportContext) throws -> File
}

extension WidgetSnapshotExporter {
    /// Builds and writes the file. Returns the kinds to reload: none when the
    /// file did not change.
    ///
    /// A build of a file that carries content and fails with the content
    /// switch off removes the file: the one an earlier write left may hold
    /// titles the switch now hides. A file without content stays.
    func export(_ context: WidgetExportContext, to files: WidgetSnapshotStore, generation: UInt64) -> [String] {
        do {
            return try files.write(build(context), generation: generation) ? kinds : []
        } catch {
            Log.storage.error("a widget snapshot file was not written", .code(ErrorMapping.userFacing(error).code))
            guard carriesContent, !context.device.showContent else { return [] }
            do {
                return try files.remove(File.self, generation: generation) ? kinds : []
            } catch {
                Log.storage.fault(
                    "a widget snapshot file survived the content switch", .code(ErrorMapping.userFacing(error).code)
                )
                return []
            }
        }
    }
}

@MainActor
final class WidgetSnapshotWriter {
    private enum WriteScope { case tasks, full }

    /// The open vault's writer, for code outside the vault's views (widget
    /// intents, outbox replay, background refresh). Nil until a vault opens.
    static weak var current: WidgetSnapshotWriter?

    /// Runs before every export, such as draining the widget outbox so a file
    /// never undoes an action the widget already shows.
    var prepare: (@MainActor () async -> Void)?

    private let vault: Vault
    private let secureStore: any SecureStore
    private let exporters: [any WidgetSnapshotExporter]
    private let files: WidgetSnapshotStore
    /// The store's generation when this writer was made. A clear since then
    /// (sign-out, revocation, vault switch) retires the writer for good.
    private let generation: UInt64
    private let executor: CoreExecutor
    private let device: @MainActor () -> WidgetDeviceSettings
    private let reload: @MainActor (String) -> Void
    private let now: @Sendable () -> Date
    private let timeZone: @MainActor () -> TimeZone
    private let sleep: @Sendable (Duration) async throws -> Void
    private let discover: @MainActor () async -> WidgetPlacements?
    private let hasNotes: Bool
    private let taskExporters: [any WidgetSnapshotExporter]

    private var discovery: Task<Void, Never>?
    private var installedTaskLists: Set<TaskListSelection>?
    private var exportedTaskLists: Set<TaskListSelection>?
    private var taskDiscoveryFailed = false
    private var installedNotes: WidgetPlacements.Placed?
    private var exportedNotes: WidgetPlacements.Placed?
    private var knownNotes = WidgetPlacements.Placed()
    private var run: Task<Void, Never>?
    private var requested: WriteScope?
    private var debounce: Task<Void, Never>?
    private var exportedTimeZone: TimeZone?
    private var timeZoneChanges: AnyCancellable?

    /// How long after a foreground sync pass the snapshot is rewritten, so a
    /// burst of passes costs one write.
    static let syncDebounce = Duration.seconds(6)

    init(
        vault: Vault,
        secureStore: any SecureStore,
        exporters: [any WidgetSnapshotExporter],
        files: WidgetSnapshotStore = .shared,
        executor: CoreExecutor = .background,
        device: @escaping @MainActor () -> WidgetDeviceSettings = { .current() },
        reload: @escaping @MainActor (String) -> Void = { WidgetCenter.shared.reloadTimelines(ofKind: $0) },
        now: @escaping @Sendable () -> Date = { Date() },
        timeZone: @escaping @MainActor () -> TimeZone = { .current },
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        discover: @escaping @MainActor () async -> WidgetPlacements? = { await WidgetPlacements.read() }
    ) {
        self.vault = vault
        self.secureStore = secureStore
        self.exporters = exporters
        self.files = files
        generation = files.generation
        self.executor = executor
        self.device = device
        self.reload = reload
        self.now = now
        self.timeZone = timeZone
        self.sleep = sleep
        self.discover = discover
        hasNotes = exporters.contains { $0 is NotesWidgetExporter }
        taskExporters = exporters.filter { $0 is TasksWidgetExporter }
        timeZoneChanges = NotificationCenter.default.publisher(for: .NSSystemTimeZoneDidChange)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in self?.refreshTimeZone() }
    }

    /// Writes the snapshot and returns when it is on disk.
    func write() async {
        await request().value
    }

    /// Asks for a write. Requests made while one is pending or running
    /// collapse into a single further run.
    @discardableResult
    func request() -> Task<Void, Never> {
        let write = enqueueWrite(.full)
        // Publish current settings and content without waiting for WidgetKit.
        scheduleDiscovery(after: write)
        return write
    }

    /// Re-reads WidgetKit placements without forcing a full export, writing
    /// only when placed Tasks or Notes widgets changed (e.g. on foreground
    /// resume after the user adds a project or filter widget).
    @discardableResult
    func refreshPlacements() -> Task<Void, Never>? {
        scheduleDiscovery(after: run)
    }

    @discardableResult
    private func scheduleDiscovery(after wait: Task<Void, Never>?) -> Task<Void, Never>? {
        guard isCurrent, discovery == nil,
              hasNotes || (!taskExporters.isEmpty && device().features.tasks)
        else { return discovery }
        let discover = discover
        let task = Task { [weak self] in
            if let wait { await wait.value }
            guard self?.isCurrent == true else { return }
            let placements = await discover()
            guard let self else { return }
            discovery = nil
            guard isCurrent else { return }
            if let followUp = self.applyDiscovered(placements) {
                await followUp.value
            }
        }
        discovery = task
        return task
    }

    private func applyDiscovered(_ placements: WidgetPlacements?) -> Task<Void, Never>? {
        guard let placements else {
            // WidgetKit unavailable: if Tasks ran scoped from disk without
            // confirmed placements, fall back to the bounded catalog.
            if installedTaskLists == nil, !taskDiscoveryFailed {
                taskDiscoveryFailed = true
                if exportedTaskLists != nil { return enqueueWrite(.tasks) }
            }
            return nil
        }
        taskDiscoveryFailed = false
        let tasks = taskExporters.isEmpty ? Set<TaskListSelection>() : placements.customTaskLists
        let notes = hasNotes ? placements.notes : nil
        let notesNeedRewrite = hasNotes && exportedNotes != notes
        let tasksNeedRewrite = !taskExporters.isEmpty && device().features.tasks
            && installedTaskLists != tasks
            && !(exportedTaskLists == tasks)
            && !(exportedTaskLists == nil && tasks.isEmpty)
        installedTaskLists = tasks
        installedNotes = notes
        if notesNeedRewrite {
            return enqueueWrite(.full)
        }
        if tasksNeedRewrite {
            return enqueueWrite(.tasks)
        }
        return nil
    }

    private var isCurrent: Bool { files.generation == generation }

    @discardableResult
    private func enqueueWrite(_ scope: WriteScope) -> Task<Void, Never> {
        // A zone change must not replace a pending settings or vault write.
        if requested != .full { requested = scope }
        if let run { return run }
        let task = Task {
            while let scope = requested {
                requested = nil
                await runOnce(scope)
            }
            run = nil
        }
        run = task
        return task
    }

    func refreshTimeZone() {
        guard isCurrent, !taskExporters.isEmpty, device().features.tasks,
              let exportedTimeZone, exportedTimeZone != timeZone()
        else { return }
        enqueueWrite(.tasks)
    }

    /// A sync pass finished: write once the passes settle.
    @discardableResult
    func syncPassFinished() -> Task<Void, Never> {
        debounce?.cancel()
        let sleep = sleep
        let task = Task {
            do { try await sleep(Self.syncDebounce) } catch { return }
            guard !Task.isCancelled else { return }
            await write()
        }
        debounce = task
        return task
    }

    /// The vault's views went away: a pending debounced write is dropped.
    func cancelPending() {
        debounce?.cancel()
        debounce = nil
    }

    private func runOnce(_ scope: WriteScope) async {
        guard isCurrent else { return }
        if let prepare { await prepare() }
        guard isCurrent else { return }
        var placed = WidgetPlacements.Placed()
        if scope == .full, hasNotes {
            let last = files.read(NotesSnapshot.self).value
            let sameVault = last.flatMap { $0.vaultId == vault.id() ? $0 : nil }
            placed = installedNotes ?? WidgetPlacements.Placed(sameVault, vaultId: vault.id())
            knownNotes.remember(sameVault, keeping: placed)
            exportedNotes = placed
        }
        let taskLists: Set<TaskListSelection>
        let scopeTaskListsToInstalled: Bool
        if let installed = installedTaskLists {
            taskLists = installed
            scopeTaskListsToInstalled = true
        } else if !taskDiscoveryFailed, !taskExporters.isEmpty,
                  let last = files.read(TasksSnapshot.self).value, last.vaultId == vault.id() {
            taskLists = last.placedCustomLists
            scopeTaskListsToInstalled = true
        } else {
            taskLists = []
            scopeTaskListsToInstalled = false
        }
        if !taskExporters.isEmpty {
            exportedTaskLists = scopeTaskListsToInstalled ? taskLists : nil
        }
        let context = WidgetExportContext(
            vault: vault, secureStore: secureStore, device: device(), now: now(),
            outbox: WidgetOutbox(files), timeZone: timeZone(), installedTaskLists: taskLists,
            scopeTaskListsToInstalled: scopeTaskListsToInstalled, placed: placed, knownNotes: knownNotes
        )
        let zoneChanged = exportedTimeZone.map { $0 != context.timeZone } ?? false
        exportedTimeZone = context.timeZone
        let exporters = scope == .full ? self.exporters : taskExporters
        let files = files
        let generation = generation
        // Runs off the foreground `CoreExecutor.shared` queue (defaulting to
        // `CoreExecutor.background`) over `memry-core`'s SQLite WAL reader
        // pool so foreground taps and screen loads never stall behind widget
        // export. A write that lands mid-export triggers a follow-up request.
        let changed: [String]
        do {
            changed = try await executor.run {
                exporters.flatMap { $0.export(context, to: files, generation: generation) }
            }
        } catch {
            return
        }
        guard isCurrent else { return }
        var kinds = Set(changed)
        if zoneChanged, context.device.features.tasks {
            // Even if export failed, let the provider reject the old day bounds.
            for exporter in taskExporters {
                kinds.formUnion(exporter.kinds)
            }
        }
        for kind in kinds.sorted() { reload(kind) }
    }
}

/// Clears the snapshot when the vault it describes is left: sign-out,
/// revocation, a vault switch and an open vault the account no longer holds.
enum WidgetSnapshots {
    /// The app group holds the snapshot of the vault that is open now, or
    /// nothing.
    ///
    /// A removal that fails leaves a marker beside the folder, and
    /// ``retryFailedClear(_:)`` removes the folder at the next launch or vault
    /// open. Writes started before the failed removal are dropped either way:
    /// the store's generation moved.
    static func clear(_ files: WidgetSnapshotStore = .shared) {
        Task { await EventActivities.endAll() }
        defer { WidgetCenter.shared.reloadAllTimelines() }
        let marker = files.failedClearMarker
        do {
            try files.clear()
        } catch {
            Log.storage.fault("the widget snapshot survived", .code(ErrorMapping.userFacing(error).code))
            if let marker, !FileManager.default.createFile(atPath: marker.path, contents: nil) {
                Log.storage.fault("a failed widget snapshot clear could not be recorded")
            }
            return
        }
        guard let marker, FileManager.default.fileExists(atPath: marker.path) else { return }
        do {
            try FileManager.default.removeItem(at: marker)
        } catch {
            Log.storage.error("a widget snapshot clear marker stayed", .code(ErrorMapping.userFacing(error).code))
        }
    }

    /// Runs a clear that failed once more. Called at launch and before an
    /// opened vault's writer starts, when no file in the group is the open
    /// vault's yet; with no failed clear behind it, it does nothing.
    static func retryFailedClear(_ files: WidgetSnapshotStore = .shared) {
        guard let marker = files.failedClearMarker, FileManager.default.fileExists(atPath: marker.path) else { return }
        clear(files)
    }
}

extension WidgetSnapshotStore {
    /// `<group>/widgets.clear-failed`: a clear of this store failed and has
    /// not run since. App-only; the extension never reads it.
    var failedClearMarker: URL? {
        folder?.deletingLastPathComponent().appendingPathComponent("widgets.clear-failed")
    }
}
