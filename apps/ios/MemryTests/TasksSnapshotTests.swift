import Foundation
import SwiftUI
import Testing

@testable import Memry

// #4923. `tasks.json` schema 1 as a shipped format, and the rules the Tasks
// widget's page applies to what it draws and reads out.

private func list(rows: [String], overdue: Int = 0, done: [String] = []) -> TasksSnapshot.List {
    TasksSnapshot.List(
        rows: rows, overdue: overdue,
        headers: overdue > 0 ? [TasksSnapshot.Header(row: 0, title: "Overdue", isOverdue: true, isContent: false)] : [],
        openCount: rows.count, done: done, doneCount: done.count, total: rows.count + done.count
    )
}

private let schemaOneSnapshot = TasksSnapshot(
    vaultId: "vault-1",
    writtenAt: Date(timeIntervalSince1970: 1_800_000_000),
    days: [TasksSnapshot.Day(date: "2027-01-15", lists: ["today": list(rows: ["t1"], overdue: 1, done: ["t2"])])],
    lists: ["all": list(rows: ["t1"])],
    tasks: [
        "t1": TasksSnapshot.Row(
            title: "Call", priority: 2, dueDate: "2027-01-14", dueTime: "09:30", isDone: false, isRepeating: true,
            hasOpenSubtasks: true, projectId: "p", projectColor: "#ff0000", path: ["Home", "Plan"]
        ),
        "t2": TasksSnapshot.Row(
            title: nil, priority: 0, dueDate: nil, dueTime: nil, isDone: true, isRepeating: false,
            hasOpenSubtasks: false, projectId: "p", projectColor: nil, path: nil
        )
    ]
)

private func row(_ title: String?) -> TasksSnapshot.Row {
    TasksSnapshot.Row(
        title: title, priority: 0, dueDate: nil, dueTime: nil, isDone: false, isRepeating: false,
        hasOpenSubtasks: false, projectId: "p", projectColor: nil, path: nil
    )
}

@Suite("Tasks snapshot")
struct TasksSnapshotTests {
    /// Widgets of an older or newer build read this file: its key names are
    /// the contract.
    @Test("tasks.json schema 1 keeps its key names, and a newer file with extra fields still reads")
    func schemaOne() throws {
        let group = try TemporaryGroup()
        let schemaOne = ##"{"days":[{"date":"2027-01-15","lists":{"today":{"done":["t2"],"doneCount":1,"##
            + ##""headers":[{"isContent":false,"isOverdue":true,"row":0,"title":"Overdue"}],"##
            + ##""openCount":1,"overdue":1,"rows":["t1"],"total":2}}}],"##
            + ##""lists":{"all":{"done":[],"doneCount":0,"headers":[],"openCount":1,"overdue":0,"rows":["t1"],"##
            + ##""total":1}},"##
            + ##""schema":1,"tasks":{"t1":{"dueDate":"2027-01-14","dueTime":"09:30","hasOpenSubtasks":true,"##
            + ##""isDone":false,"isRepeating":true,"path":["Home","Plan"],"priority":2,"projectColor":"#ff0000","##
            + ##""projectId":"p","title":"Call"},"t2":{"hasOpenSubtasks":false,"isDone":true,"isRepeating":false,"##
            + ##""priority":0,"projectId":"p"}},"vaultId":"vault-1","writtenAt":"2027-01-15T08:00:00Z"}"##

        try group.store.write(schemaOneSnapshot)

        let written = try Data(contentsOf: group.folder.appendingPathComponent(TasksSnapshot.fileName))
        #expect(String(bytes: written, encoding: .utf8) == schemaOne)
        let decoded: SnapshotRead<TasksSnapshot> = WidgetSnapshotStore.decode(Data(schemaOne.utf8))
        #expect(decoded.value == schemaOneSnapshot)

        let newer = schemaOne
            .replacingOccurrences(of: #""schema":1,"#, with: #""schema":1,"sections":[],"#)
            .replacingOccurrences(of: #""total":1}"#, with: #""total":1,"pinned":["t1"]}"#)
            .replacingOccurrences(of: #""projectId":"p","title""#, with: #""projectId":"p","tags":["x"],"title""#)
        let read: SnapshotRead<TasksSnapshot> = WidgetSnapshotStore.decode(Data(newer.utf8))
        #expect(read.value == schemaOneSnapshot)
    }

    /// #4924. Project and filter lists, and the names the edit sheet lists,
    /// are optional fields of schema 1: a file without them still reads.
    @Test("tasks.json schema 1 with projects and filters keeps its key names")
    func schemaOneProjects() throws {
        let empty = ##"{"done":[],"doneCount":0,"headers":[],"openCount":1,"overdue":0,"rows":["t1"],"total":1}"##
        let golden = ##"{"days":[{"date":"2027-01-15","lists":{"filter:f1":"## + empty + ##"}}],"##
            + ##""filters":[{"id":"f1","name":"Urgent"}],"lists":{"project:p":"## + empty + ##"},"##
            + ##""projects":[{"color":"#ff0000","icon":"star","id":"p","name":"Home"},{"id":"q"}],"##
            + ##""schema":1,"tasks":{},"vaultId":"vault-1","##
            + ##""writtenAt":"2027-01-15T08:00:00Z"}"##
        var snapshot = TasksSnapshot(
            vaultId: "vault-1",
            writtenAt: Date(timeIntervalSince1970: 1_800_000_000),
            days: [TasksSnapshot.Day(date: "2027-01-15", lists: ["filter:f1": list(rows: ["t1"])])],
            lists: ["project:p": list(rows: ["t1"])],
            tasks: [:]
        )
        snapshot.projects = [
            TasksSnapshot.Project(id: "p", name: "Home", color: "#ff0000", icon: "star"),
            TasksSnapshot.Project(id: "q", name: nil, color: nil, icon: nil)
        ]
        snapshot.filters = [TasksSnapshot.Filter(id: "f1", name: "Urgent")]
        let group = try TemporaryGroup()
        try group.store.write(snapshot)

        let written = try Data(contentsOf: group.folder.appendingPathComponent(TasksSnapshot.fileName))
        #expect(String(bytes: written, encoding: .utf8) == golden)
        let decoded: SnapshotRead<TasksSnapshot> = WidgetSnapshotStore.decode(Data(golden.utf8))
        #expect(decoded.value == snapshot)
        #expect(decoded.value?.list(.project(id: "p"), on: "2027-01-15")?.rows == ["t1"])
        #expect(decoded.value?.list(.filter(id: "f1"), on: "2027-01-15")?.rows == ["t1"])
        #expect(decoded.value?.list(.filter(id: "f1"), on: "2027-01-16") == nil)
    }

    @Test("a list with every task done says the list's empty title; only Today is caught up")
    func noOpenTitle() {
        for key in TaskListKey.allCases {
            let page = TasksPage(
                key: key, today: "2027-01-15", list: list(rows: [], done: ["t2"]), tasks: [:], vaultId: "vault-1",
                showContent: true
            )
            #expect(page.noOpenTitle == (key == .today ? TasksCopy.allCaughtUp : key.emptyTitle), "\(key)")
        }
        #expect(TaskListKey.tomorrow.emptyTitle != TasksCopy.allCaughtUp)
    }

    @Test("VoiceOver reads a row's title, except where a locked device redacts it")
    func accessibilityTitle() {
        #expect(TaskWidgetRow.accessibilityTitle(row("Call the bank"), redactions: []) == "Call the bank")
        #expect(TaskWidgetRow.accessibilityTitle(row("Call the bank"), redactions: .privacy).isEmpty)
        #expect(TaskWidgetRow.accessibilityTitle(row("Call the bank"), redactions: [.privacy, .placeholder]).isEmpty)
        #expect(TaskWidgetRow.accessibilityTitle(row(nil), redactions: []).isEmpty)
    }
}
