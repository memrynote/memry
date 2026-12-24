import Foundation
import MemryCore
import Observation
import SwiftUI

// TP054. The task writes a note screen makes: ticking a task line, and turning
// a checklist item into a task (FR-058).
//
// **Every rule is the core's** (D5). Completing a task from its line goes
// through `Tasks.complete`, which also ticks the line in every note that holds
// it, rolls a repeating task and completes open subtasks; converting a
// checklist item goes through `Tasks.convertChecklistItem`, which resolves the
// project (parent task line, note, default, Inbox), makes a subtask when the
// item sits under a task line, and rewrites the block. This file only carries
// the call and reports what came back.

/// The task write surface a note screen needs.
protocol NoteTaskWriting: Sendable {
    func complete(taskId: String, localNow: String) async throws
    func uncomplete(taskId: String) async throws
    /// The new task's id, or `nil` when the block is not a convertible
    /// checklist item (no text, already a task, or no project to file it in).
    func convertChecklistItem(noteId: String, blockId: String, localNow: String) async throws
        -> String?
    /// The conversion desktop's editor makes as a line is typed, held to its
    /// `convertChecklistsToTasks` setting; `nil` when the line stays a checkbox.
    func convertTypedChecklistItem(noteId: String, blockId: String, localNow: String) async throws
        -> String?
    func applyTaskCommand(noteId: String, expected: Block, text: String, base: String, localNow: String) async throws -> NoteTaskCommand?
    func replayTaskCommand(noteId: String, step: NoteTaskCommand, undo: Bool) async throws -> NoteTaskCommand?
    /// Rewrites a task's linked notes, dropping `unlink` and adding `link`,
    /// for a task line moved to another note (desktop's `relinkTaskNotes`).
    func relinkNotes(taskId: String, unlink: String, link: String) async throws
}

extension NoteTaskWriting {
    /// A surface with no task reads (test fakes) leaves the links alone.
    func relinkNotes(taskId: String, unlink: String, link: String) async throws {}
}

/// The production surface: the core's own `Tasks`, over the shell's one serial
/// core queue.
struct CoreNoteTasks: NoteTaskWriting {
    private let vault: Vault
    private let store: any SecureStore
    private let executor: CoreExecutor

    init(vault: Vault, store: any SecureStore, executor: CoreExecutor) {
        self.vault = vault
        self.store = store
        self.executor = executor
    }

    /// Minted per write, for the reason `CoreNotesWriter` gives: a keychain
    /// locked when the write happens is what matters.
    private func tasks() throws -> Tasks {
        try vault.tasks(store: store)
    }

    func complete(taskId: String, localNow: String) async throws {
        let completion = try await executor.run { try tasks().complete(id: taskId, localNow: localNow) }
        TasksTelemetry.track(completion.change)
    }

    func uncomplete(taskId: String) async throws {
        TasksTelemetry.track(try await executor.run { try tasks().uncomplete(id: taskId) })
    }

    func convertChecklistItem(noteId: String, blockId: String, localNow: String) async throws -> String? {
        let id = try await executor.run {
            try tasks().convertChecklistItem(noteId: noteId, blockId: blockId, localNow: localNow)
        }
        if id != nil {
            Telemetry.shared.track(.taskCreated, surface: .tasks, action: "created", objectType: "task", result: .success)
        }
        return id
    }

    func convertTypedChecklistItem(noteId: String, blockId: String, localNow: String) async throws -> String? {
        let id = try await executor.run {
            try tasks().convertTypedChecklistItem(noteId: noteId, blockId: blockId, localNow: localNow)
        }
        if id != nil {
            Telemetry.shared.track(.taskCreated, surface: .tasks, action: "created", objectType: "task", result: .success)
        }
        return id
    }

    func applyTaskCommand(noteId: String, expected: Block, text: String, base: String, localNow: String) async throws -> NoteTaskCommand? {
        let step = try await executor.run {
            try tasks().applyNoteTaskCommand(noteId: noteId, expected: expected, text: text, base: base, localNow: localNow)
        }
        if step?.task != nil {
            Telemetry.shared.track(.taskCreated, surface: .tasks, action: "created", objectType: "task", result: .success)
        }
        return step
    }

    func replayTaskCommand(noteId: String, step: NoteTaskCommand, undo: Bool) async throws -> NoteTaskCommand? {
        try await executor.run { try tasks().replayNoteTaskCommand(noteId: noteId, step: step, undo: undo) }
    }

    /// One read and one write, as desktop's: a task that is gone, or whose
    /// links already say so, is left alone.
    func relinkNotes(taskId: String, unlink: String, link: String) async throws {
        try await executor.run {
            let tasks = try tasks()
            guard let task = try tasks.get(id: taskId) else { return }
            let current = task.linkedNoteIds
            let next = NoteTaskLinks.relinked(current, unlink: unlink, link: link)
            if next != current { TasksTelemetry.track(try tasks.setLinkedNoteIds(id: taskId, ids: next)) }
        }
    }
}

/// A task's linked notes after its line moved from `unlink` to `link`.
enum NoteTaskLinks {
    static func relinked(_ current: [String], unlink: String, link: String) -> [String] {
        var next = current.filter { $0 != unlink }
        if !next.contains(link) { next.append(link) }
        return next
    }
}

/// The note screen's task writes and their one failure.
@MainActor
@Observable
final class NoteTaskActions {
    private let noteId: String
    private let tasks: (any NoteTaskWriting)?

    /// The last write that did not land, for the screen's alert.
    private(set) var failure: UserFacingError?
    /// Task and block ids with a write in flight, so a second tap on the same
    /// circle cannot race the first.
    private(set) var inFlight: Set<String> = []

    /// The shell's clock, injectable for tests.
    var clock: @Sendable () -> Date = { Date() }

    init(noteId: String, tasks: (any NoteTaskWriting)?) {
        self.noteId = noteId
        self.tasks = tasks
    }

    /// Absent rather than disabled: a vault with no identity to sign with
    /// cannot write a task, and a circle that refuses is worse than a still one.
    var canWrite: Bool { tasks != nil }

    /// Completes (`done`) or reopens one task. `true` when the write landed.
    @discardableResult
    func setDone(_ done: Bool, taskId: String) async -> Bool {
        guard let tasks, !inFlight.contains(taskId) else { return false }
        inFlight.insert(taskId)
        defer { inFlight.remove(taskId) }
        let now = TaskDates.localInstant(clock())
        do {
            if done {
                try await tasks.complete(taskId: taskId, localNow: now)
            } else {
                try await tasks.uncomplete(taskId: taskId)
            }
            Log.core.info("a task line was ticked or reopened from its note")
            return true
        } catch {
            report(error)
            return false
        }
    }

    /// Turns one checklist item into a task; returns the task's id.
    @discardableResult
    func convert(blockId: String) async -> String? {
        guard let tasks, !inFlight.contains(blockId) else { return nil }
        inFlight.insert(blockId)
        defer { inFlight.remove(blockId) }
        let now = TaskDates.localInstant(clock())
        do {
            guard let id = try await tasks.convertChecklistItem(
                noteId: noteId, blockId: blockId, localNow: now
            ) else {
                failure = Self.refused
                return nil
            }
            Log.core.info("a checklist item became a task", .count(1))
            return id
        } catch {
            report(error)
            return nil
        }
    }

    /// Converts a checklist line the user typed and left, as desktop's editor
    /// does on its own. A line that stays a checkbox is no failure: `false`
    /// and nothing shown.
    func convertTyped(blockId: String) async -> Bool {
        guard let tasks, !inFlight.contains(blockId) else { return false }
        inFlight.insert(blockId)
        defer { inFlight.remove(blockId) }
        do {
            let id = try await tasks.convertTypedChecklistItem(
                noteId: noteId, blockId: blockId, localNow: TaskDates.localInstant(clock())
            )
            if id != nil { Log.core.info("a typed checklist item became a task", .count(1)) }
            return id != nil
        } catch {
            report(error)
            return false
        }
    }

    func applyTaskCommand(expected: Block, text: String, base: String) async -> NoteTaskCommand? {
        guard let tasks else { return nil }
        return await taskCommand {
            try await tasks.applyTaskCommand(
                noteId: noteId, expected: expected, text: text, base: base, localNow: TaskDates.localInstant(clock())
            )
        }
    }

    func replayTaskCommand(_ step: NoteTaskCommand, undo: Bool) async -> NoteTaskCommand? {
        guard let tasks else { return nil }
        return await taskCommand { try await tasks.replayTaskCommand(noteId: noteId, step: step, undo: undo) }
    }

    private func taskCommand(_ write: @MainActor () async throws -> NoteTaskCommand?) async -> NoteTaskCommand? {
        do {
            guard let step = try await write() else {
                failure = Self.refused
                return nil
            }
            return step
        } catch {
            report(error)
            return nil
        }
    }

    /// Points a moved task line's task at the note it moved to. Best effort,
    /// as desktop's: the block already moved, so a failure is logged rather
    /// than shown.
    func relink(taskId: String, from source: String, to target: String) async {
        guard let tasks else { return }
        do {
            try await tasks.relinkNotes(taskId: taskId, unlink: source, link: target)
        } catch {
            Log.core.error("a moved task was not relinked", .code(ErrorMapping.userFacing(error).code))
        }
    }

    func dismissFailure() { failure = nil }

    /// The core answered "not convertible" rather than failing.
    static let refused = UserFacingError(
        code: "task.convert.refused",
        title: TasksCopy.convertRefusedTitle,
        guidance: TasksCopy.convertRefusedGuidance,
        recourse: .blocked,
        isUserVisible: true
    )

    private func report(_ error: any Error) {
        let mapped = ErrorMapping.userFacing(error)
        Log.core.error("a task write from a note did not land", .code(mapped.code))
        if mapped.isUserVisible { failure = mapped }
    }
}

/// What a task line or a checklist item in the body can do, as closures, so
/// the block views depend on functions rather than on the screen's models.
/// Every member is `nil` when the screen cannot do it.
struct NoteTaskBridge {
    /// Completes (`true`) or reopens (`false`) a task by id.
    var setDone: ((String, Bool) -> Void)?
    /// Opens a task in the Tasks tab.
    var open: ((String) -> Void)?
    /// Turns a checklist item into a task, by block id.
    var convert: ((String) async -> Void)?
    /// Turns a checklist item the user typed and left into a task, when
    /// desktop's editor would, by block id.
    var convertTyped: ((String) async -> Void)?
    var applyTaskCommand: ((Block, String, String) async -> NoteTaskCommand?)?
    var replayTaskCommand: ((NoteTaskCommand, Bool) async -> NoteTaskCommand?)?
    /// Nests a block under the one above it (desktop's Tab), by block id.
    var indent: ((String) -> Void)?
    /// Lifts a block one level (Shift-Tab), by block id.
    var outdent: ((String) -> Void)?
    /// Whether a write for this task or block id is in flight.
    var isBusy: (String) -> Bool = { _ in false }
    /// Relinks a task whose line moved to another note: task id, the note it
    /// left, the note it moved to.
    var relink: ((String, String, String) async -> Void)?
}

extension NoteTaskBridge {
    /// The note screen's bridge: task writes through `tasks`, nesting through
    /// the body editor, opening through the Tasks tab's router. `didChange`
    /// re-reads the note (its lines and task cards) after a write landed.
    @MainActor
    static func note(
        tasks: NoteTaskActions,
        editor: NoteEditorViewModel,
        router: TasksRouter?,
        didChange: @escaping @MainActor () async -> Void
    ) -> NoteTaskBridge {
        var bridge = NoteTaskBridge()
        bridge.open = router.map { router in { router.openTask($0) } }
        bridge.isBusy = { tasks.inFlight.contains($0) }
        if tasks.canWrite {
            bridge.relink = { taskId, source, target in
                await tasks.relink(taskId: taskId, from: source, to: target)
            }
            bridge.setDone = { id, done in
                Task { @MainActor in
                    if await tasks.setDone(done, taskId: id) { await didChange() }
                }
            }
            bridge.convert = { blockId in
                if await tasks.convert(blockId: blockId) != nil { await didChange() }
            }
            bridge.applyTaskCommand = { block, text, base in
                guard let step = await tasks.applyTaskCommand(expected: block, text: text, base: base) else { return nil }
                await didChange()
                return step
            }
            bridge.replayTaskCommand = { step, undo in
                guard let next = await tasks.replayTaskCommand(step, undo: undo) else { return nil }
                await didChange()
                return next
            }
            bridge.convertTyped = { blockId in
                if await tasks.convertTyped(blockId: blockId) { await didChange() }
            }
        }
        if editor.canEdit {
            bridge.indent = { blockId in
                Task { @MainActor in
                    await editor.indent(blockId)
                    await didChange()
                }
            }
            bridge.outdent = { blockId in
                Task { @MainActor in
                    await editor.outdent(blockId)
                    await didChange()
                }
            }
        }
        return bridge
    }
}

extension EnvironmentValues {
    /// The note screen's task affordances; `nil` outside a note screen.
    @Entry var noteTasks: NoteTaskBridge?
}
