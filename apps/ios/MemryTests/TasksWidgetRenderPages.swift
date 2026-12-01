import Foundation
import WidgetKit

@testable import Memry

// #4923. The pages `WidgetRenderTests` draws the Tasks widgets from: a long
// Today with an overdue row, a subtask, times and every priority, and the
// states around it. Dates are fixed, so each render is the same every day.

enum TasksWidgetRenderPages {
    static let today = "2026-01-14"

    private struct Seed {
        let title: String
        let priority: Int
        let due: String?
        let time: String?

        init(_ title: String, _ priority: Int, _ due: String?, _ time: String?) {
            (self.title, self.priority, self.due, self.time) = (title, priority, due, time)
        }
    }

    private static let rows: [Seed] = [
        Seed("Send the quarterly report to finance", 3, "2026-01-12", nil),
        Seed("Renew passport", 2, today, nil),
        Seed("Call the plumber about the leak", 4, today, "09:30"),
        Seed("Review the design draft", 2, today, nil),
        Seed("Water the plants", 1, today, nil),
        Seed("Plan the trip", 2, today, "14:00"),
        Seed("Book the flight", 0, today, nil),
        Seed("Pick up the dry cleaning", 0, today, "18:00"),
        Seed("Reply to Ana", 1, today, nil),
        Seed("Prepare slides for Monday", 3, today, nil),
        Seed("Read chapter four", 0, today, nil),
        Seed("Order printer ink", 0, today, nil)
    ]

    static func page(
        _ key: TaskListKey = .today, open: Int = 12, done: Int = 3, showContent: Bool = true
    ) -> TasksPage {
        var tasks: [String: TasksSnapshot.Row] = [:]
        for (index, row) in rows.prefix(open).enumerated() {
            let due = key == .tomorrow ? "2026-01-15" : row.due
            tasks["t\(index)"] = TasksSnapshot.Row(
                title: showContent ? row.title : nil, priority: row.priority, dueDate: due, dueTime: row.time,
                isDone: false,
                isRepeating: index == 4, hasOpenSubtasks: index == 5, projectId: "p", projectColor: nil,
                path: index == 6 && showContent ? ["Home", "Plan the trip"] : nil
            )
        }
        // Every seed due before today sits under Overdue, never under Today.
        let late = key == .tomorrow ? 0 : rows.prefix(open).filter { ($0.due ?? today) < today }.count
        let list = TasksSnapshot.List(
            rows: (0 ..< min(open, rows.count)).map { "t\($0)" },
            overdue: late,
            headers: late == 0 ? [] : [
                TasksSnapshot.Header(row: 0, title: TasksCopy.overdueGroup, isOverdue: true, isContent: false)
            ] + (late < open ? [
                TasksSnapshot.Header(row: late, title: TasksCopy.tabToday, isOverdue: false, isContent: false)
            ] : []),
            openCount: open == 12 ? 14 : open,
            done: [],
            doneCount: done,
            total: (open == 12 ? 14 : open) + done
        )
        return TasksPage(key: key, today: today, list: list, tasks: tasks, vaultId: "vault-1", showContent: showContent)
    }

    /// #4932. Today with checkboxes and the done rows under Completed.
    static func checkboxes() -> TasksPage {
        var page = page(open: 6, done: 2)
        page = TasksPage(
            key: page.key, today: page.today,
            list: TasksSnapshot.List(
                rows: page.list.rows, overdue: page.list.overdue, headers: page.list.headers,
                openCount: page.list.openCount, done: ["d0", "d1"], doneCount: 2, total: page.list.total
            ),
            tasks: page.tasks.merging([
                "d0": TasksSnapshot.Row(
                    title: "Pay the rent", priority: 0, dueDate: today, dueTime: nil, isDone: true,
                    isRepeating: false, hasOpenSubtasks: false, projectId: "p", projectColor: nil, path: nil
                ),
                "d1": TasksSnapshot.Row(
                    title: "Stretch", priority: 1, dueDate: today, dueTime: nil, isDone: true,
                    isRepeating: false, hasOpenSubtasks: false, projectId: "p", projectColor: nil, path: nil
                )
            ]) { first, _ in first },
            vaultId: page.vaultId, showContent: true, showCompleted: true, checkboxes: true
        )
        return page
    }

    /// One render: a state's name, its entry and the families it is drawn in.
    struct Render {
        let state: String
        let entry: TasksEntry
        let families: [WidgetFamily]

        init(_ state: String, _ entry: TasksEntry, _ families: [WidgetFamily]) {
            (self.state, self.entry, self.families) = (state, entry, families)
        }
    }

    static func entry(_ state: WidgetState<TasksPage>, list: TaskListSelection = .tab(.today)) -> TasksEntry {
        TasksEntry(date: .now, list: list, state: state)
    }

    /// #4924. A project's list (its hub's rows, no headers), with three done
    /// rows; `isGone` once it is archived.
    static func project(
        showCompleted: Bool = false, showContent: Bool = true, isGone: Bool = false, filter: Bool = false
    ) -> TasksEntry {
        let base = page(.all, open: 5, showContent: showContent)
        var tasks = base.tasks
        let doneTitles = ["Draft the brief", "Send the invoice", "Book the venue"]
        for (index, title) in doneTitles.enumerated() {
            tasks["d\(index)"] = TasksSnapshot.Row(
                title: showContent ? title : nil, priority: 0, dueDate: "2026-01-13", dueTime: nil, isDone: true,
                isRepeating: false, hasOpenSubtasks: false, projectId: "p", projectColor: "#e07888", path: nil
            )
        }
        let list = isGone ? TasksSnapshot.List.empty : TasksSnapshot.List(
            rows: base.list.rows, overdue: 0, openCount: base.list.rows.count,
            done: doneTitles.indices.map { "d\($0)" }, doneCount: doneTitles.count,
            total: base.list.rows.count + doneTitles.count
        )
        let selection: TaskListSelection = filter ? .filter(id: "f") : .project(id: "p")
        let name = isGone || !showContent ? nil : filter ? "Urgent this week" : "Home renovation"
        let scope = TaskListScope(
            selection: selection, name: name, color: filter || isGone ? nil : "#e07888", isGone: isGone
        )
        let page = TasksPage(
            key: .all, today: today, list: list, tasks: tasks, vaultId: "vault-1", showContent: showContent,
            scope: scope, showCompleted: showCompleted
        )
        return entry(.content(page), list: selection)
    }

    /// The families the Tasks widget supports, extra large only where the
    /// screen has it.
    static func families(_ canvas: WidgetCanvas) -> [WidgetFamily] {
        var families: [WidgetFamily] = [.systemSmall, .systemMedium, .systemLarge]
        if (try? canvas.size(.systemExtraLarge)) != nil { families.append(.systemExtraLarge) }
        return families + [.accessoryRectangular, .accessoryInline]
    }
}
