import AppIntents
import SwiftUI
import WidgetKit

// #4932. A task row's circle: drawn alone, or as the button that completes or
// reopens the task (`ToggleTaskIntent`). A task with open subtasks never gets
// the button: the app asks what to do with them, so its circle opens the
// task with the rest of the row.

/// The circle in its priority's colour: ticked when done, dashed with open
/// subtasks.
struct TaskWidgetCircle: View {
    let row: TasksSnapshot.Row

    var body: some View {
        Image(systemName: row.isDone ? "checkmark.circle" : row.hasOpenSubtasks ? "circle.dashed" : "circle")
            .font(Tokens.Typography.caption.font.weight(.semibold))
            .foregroundStyle(color)
    }

    private var color: Color {
        if row.isDone { return Tokens.Text.tertiary.color }
        return row.priority > 0 ? Tokens.Task.priority(Int64(row.priority)).color : Tokens.Text.tertiary.color
    }
}

/// The circle as a button: "Complete <title>", or "Reopen <title>" on a done
/// row. The title is left out where a locked device redacts it.
struct TaskWidgetCheckbox: View {
    let row: TasksSnapshot.Row
    let intent: ToggleTaskIntent
    @Environment(\.redactionReasons) private var redactions

    var body: some View {
        Button(intent: intent) {
            TaskWidgetCircle(row: row)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(
            TasksWidgetCopy.toggle(TaskWidgetRow.accessibilityTitle(row, redactions: redactions), done: row.isDone)
        )
    }
}

extension TasksPage {
    /// The intent a row's circle runs, or nil where the circle is part of the
    /// row's link: checkboxes off, titles hidden, or open subtasks.
    func toggleIntent(_ id: String, _ row: TasksSnapshot.Row) -> ToggleTaskIntent? {
        guard checkboxes, showContent, row.isDone || !row.hasOpenSubtasks else { return nil }
        return ToggleTaskIntent(taskId: id, vaultId: vaultId, done: !row.isDone)
    }
}
