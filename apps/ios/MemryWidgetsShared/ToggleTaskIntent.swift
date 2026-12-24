import AppIntents
import Foundation
import os
import WidgetKit

// #4932. A task's circle in a widget. `perform()` appends the action to the
// outbox, then draws it in `tasks.json`, then hands the outbox to the app's
// action host when it runs in the app process. The type name and the
// parameter names are stored with every placed widget and never change.
// #4935: `perform()` runs in the app. Xcode 27 writes the `.main` target into
// the intent's static metadata, which iOS 26.5 honours too (#4933), so every
// OS takes the same path; the extension's copy never runs it.

/// Completes (`done`) or reopens a task from a widget.
struct ToggleTaskIntent: AppIntent {
    static let title: LocalizedStringResource = "Toggle Task"
    static let isDiscoverable = false

    /// Set by the app at launch: applies the outbox, and returns by its
    /// deadline. The extension has none, and the app applies the action when
    /// it next runs.
    @MainActor static var host: (@MainActor () async -> Void)?

    #if compiler(>=6.4)
    @available(iOS 27.0, *)
    static var allowedExecutionTargets: IntentExecutionTargets { .main }
    #endif

    @Parameter(title: "Task")
    var taskId: String

    @Parameter(title: "Vault")
    var vaultId: String

    /// The state the tap asks for: true completes, false reopens.
    @Parameter(title: "Done")
    var done: Bool

    init() {}

    /// Widgets do not resolve an intent's parameters, so each is set here.
    init(taskId: String, vaultId: String, done: Bool) {
        self.taskId = taskId
        self.vaultId = vaultId
        self.done = done
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        let now = Date()
        let action = WidgetAction(
            vaultId: vaultId,
            createdAt: now,
            kind: done ? .completeTask : .reopenTask,
            taskId: taskId,
            localNow: TaskDates.localInstant(now),
            order: .current()
        )
        await Self.toggle(action, files: .shared, host: Self.host)
        return .result()
    }

    /// The tap. The action is on disk before the widget draws it: a failed
    /// append changes nothing the widget shows, and a crash after it leaves
    /// an action the app still applies. Errors are logged, never thrown: the
    /// system shows nothing useful for a thrown error.
    ///
    /// - Returns: whether the action was recorded.
    @MainActor
    @discardableResult
    static func toggle(
        _ action: WidgetAction, files: WidgetSnapshotStore, host: (@MainActor () async -> Void)?
    ) async -> Bool {
        do {
            try WidgetOutbox(files).append(action)
        } catch {
            WidgetOutbox.log.error("a widget tap was not recorded: \(error.localizedDescription, privacy: .public)")
            return false
        }
        patch(action, files: files)
        await host?()
        return true
    }

    /// Draws the action in `tasks.json` when the file is the action's vault's.
    /// The file keeps its `writtenAt`: it says how old the vault's data is.
    private static func patch(_ action: WidgetAction, files: WidgetSnapshotStore) {
        guard let file = files.read(TasksSnapshot.self).value, file.vaultId == action.vaultId else { return }
        do {
            try files.write(file.toggling(action.taskId, done: action.kind == .completeTask))
        } catch {
            WidgetOutbox.log.error("a widget tap was not drawn: \(error.localizedDescription, privacy: .public)")
        }
    }
}
