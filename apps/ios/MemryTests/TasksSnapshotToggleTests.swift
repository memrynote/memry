import Foundation
import Testing

@testable import Memry

// #4932. The display patch a checkbox tap draws in `tasks.json`: the task
// moves between the open and done rows of every list holding it, on every
// day, and the counts the progress footer draws follow.

private func header(_ row: Int, _ title: String, overdue: Bool = false) -> TasksSnapshot.Header {
    TasksSnapshot.Header(row: row, title: title, isOverdue: overdue, isContent: false)
}

@Suite("Tasks snapshot toggle")
struct TasksSnapshotToggleTests {
    @Test("completing a task on a date list moves it to done and raises the done count")
    func completeOnDateList() throws {
        let patched = outboxSnapshot().toggling("t1", done: true)

        let today = try #require(patched.list(.today, on: "2027-01-15"))
        #expect(today.rows == ["t2"])
        #expect(today.done == ["t1", "t3"])
        #expect((today.openCount, today.doneCount, today.total) == (1, 2, 3))
        #expect(patched.tasks["t1"]?.isDone == true)
    }

    @Test("completing a task changes every list that holds it, the project list included")
    func completeInSeveralLists() throws {
        var file = outboxSnapshot()
        let tomorrow = TasksSnapshot.List(rows: ["t1"], overdue: 0, openCount: 1, done: [], doneCount: 0, total: 1)
        file.days.append(TasksSnapshot.Day(date: "2027-01-16", lists: ["tomorrow": tomorrow]))

        let patched = file.toggling("t1", done: true)

        let project = try #require(patched.list(.project(id: "p"), on: "2027-01-15"))
        #expect(project.rows.isEmpty)
        #expect(project.done == ["t1"])
        #expect((project.openCount, project.doneCount) == (0, 1))
        #expect(patched.days[1].lists["tomorrow"]?.done == ["t1"])
        #expect(patched.list(.today, on: "2027-01-15")?.rows == ["t2"])
    }

    @Test("reopening a done task moves it back to the open rows")
    func reopen() throws {
        let patched = outboxSnapshot().toggling("t3", done: false)

        let today = try #require(patched.list(.today, on: "2027-01-15"))
        #expect(today.rows == ["t3", "t1", "t2"])
        #expect(today.done.isEmpty)
        #expect((today.openCount, today.doneCount, today.total) == (3, 0, 3))
        #expect(patched.tasks["t3"]?.isDone == false)
    }

    @Test("check, uncheck, check draws the task done once")
    func checkUncheckCheck() {
        let file = outboxSnapshot()
        let patched = file.toggling("t1", done: true).toggling("t1", done: false).toggling("t1", done: true)

        #expect(patched.list(.today, on: "2027-01-15")?.done.filter { $0 == "t1" }.count == 1)
        #expect(patched.list(.today, on: "2027-01-15")?.doneCount == 2)
        #expect(file.toggling("t1", done: true).toggling("t1", done: true) == file.toggling("t1", done: true))
    }

    @Test("a task no list holds, or one already in that state, leaves the file as it is")
    func noChange() {
        let file = outboxSnapshot()
        #expect(file.toggling("gone", done: true) == file)
        #expect(file.toggling("t3", done: true) == file)
        #expect(file.toggling("t1", done: false) == file)
    }

    @Test("the overdue count and the section headers follow a completed row")
    func headersFollow() {
        // Overdue: a, b. Today: c, d. Then a header with one row: e.
        let list = TasksSnapshot.List(
            rows: ["a", "b", "c", "d", "e"], overdue: 2,
            headers: [header(0, "Overdue", overdue: true), header(2, "Today"), header(4, "Home")],
            openCount: 5, done: [], doneCount: 0, total: 5
        )

        let first = list.toggling("a", done: true)
        #expect(first.overdue == 1)
        #expect(first.headers.map(\.row) == [0, 1, 3])

        let lastOfSection = list.toggling("e", done: true)
        #expect(lastOfSection.headers.map(\.title) == ["Overdue", "Today"])

        let middle = list.toggling("c", done: true)
        #expect(middle.overdue == 2)
        #expect(middle.headers.map(\.row) == [0, 2, 3])

        let reopened = first.toggling("a", done: false)
        #expect(reopened.rows == ["b", "a", "c", "d", "e"])
        #expect(reopened.headers.map(\.row) == [0, 1, 4])
    }
}
