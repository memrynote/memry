import AppIntents
import Foundation
import SwiftUI
import Testing

@testable import Memry

// #4924. A Tasks widget pointed at a project or a saved filter: the stored
// `list` value, the edit sheet's options, the timeline's states for a list
// that is there, gone or not yet written, and `showCompleted`.

private let day = "2026-01-14"
private let now: Date = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    return calendar.date(from: DateComponents(year: 2026, month: 1, day: 14, hour: 12)) ?? .now
}()

private func row(_ title: String, done: Bool = false) -> TasksSnapshot.Row {
    TasksSnapshot.Row(
        title: title, priority: 0, dueDate: nil, dueTime: nil, isDone: done, isRepeating: false,
        hasOpenSubtasks: false, projectId: "work", projectColor: "#ff0000", path: nil
    )
}

private func list(_ rows: [String], done: [String] = []) -> TasksSnapshot.List {
    TasksSnapshot.List(
        rows: rows, overdue: 0, openCount: rows.count, done: done, doneCount: done.count,
        total: rows.count + done.count
    )
}

/// One day with Today, a project `work` and a filter `urgent`.
private func file(projects: [TasksSnapshot.Project]? = nil, filters: [TasksSnapshot.Filter]? = nil) -> TasksSnapshot {
    var file = TasksSnapshot(
        vaultId: "vault-1", writtenAt: now,
        days: [TasksSnapshot.Day(date: day, lists: ["today": list(["t1"]), "filter:urgent": list(["t2"])])],
        lists: ["all": list(["t1", "t2"]), "project:work": list(["t2"], done: ["t3"])],
        tasks: ["t1": row("Today only"), "t2": row("Work task"), "t3": row("Work done", done: true)]
    )
    file.projects = projects ?? [TasksSnapshot.Project(id: "work", name: "Work", color: "#ff0000")]
    file.filters = filters ?? [TasksSnapshot.Filter(id: "urgent", name: "Urgent")]
    return file
}

private func meta(showContent: Bool = true) -> SnapshotRead<WidgetMeta> {
    .found(sampleMeta(features: .allOn, showContent: showContent))
}

private func page(_ entry: TasksEntry) -> TasksPage? {
    if case let .content(page) = entry.state { page } else { nil }
}

private func state(_ entry: TasksEntry) -> String {
    switch entry.state {
    case .content: "content"
    case .empty: "empty"
    case .noSnapshot: "noSnapshot"
    case .stale: "stale"
    case .moduleOff: "moduleOff"
    }
}

private func entry(
    _ list: String, file: SnapshotRead<TasksSnapshot>, showCompleted: Bool = false, showContent: Bool = true
) -> TasksEntry {
    TasksTimeline.entry(
        TaskListSelection(list), showCompleted: showCompleted, file: file,
        meta: meta(showContent: showContent), at: now, zone: .gmt
    )
}

@Suite("Tasks widget: projects and filters")
struct TasksWidgetListsTests {
    @Test("a stored list value names its list without a snapshot; a malformed one is Today")
    func selection() {
        #expect(TaskListSelection("project:abc") == .project(id: "abc"))
        #expect(TaskListSelection("filter:f-1") == .filter(id: "f-1"))
        #expect(TaskListSelection("all") == .tab(.all))
        for bad in [nil, "", "project:", "filter:", "tag:x", "Project:abc"] {
            #expect(TaskListSelection(bad) == .tab(.today), "\(bad ?? "nil")")
        }
        #expect(TaskListSelection.project(id: "abc").id == "project:abc")
        #expect(TaskListSelection.filter(id: "f-1").id == "filter:f-1")
        #expect(TaskListSelection.project(id: "abc").key == .all)
        var intent = TasksConfigurationIntent()
        intent.list = "project:abc"
        #expect(intent.selection == .project(id: "abc"))
        #expect(intent.showCompleted == false)
    }

    @Test("the edit sheet lists the four lists, then Projects, then Filters, from tasks.json")
    func options() async throws {
        let snapshot = file()
        let sections = TaskListOptions.sections(projects: snapshot.projects, filters: snapshot.filters, showContent: true)
        #expect(sections.map(\.title) == [nil, TasksWidgetCopy.projectsSection, TasksWidgetCopy.filtersSection])
        #expect(sections[0].items.map(\.id) == ["today", "tomorrow", "next7", "all"])
        #expect(sections[1].items == [TaskListOptions.Item(id: "project:work", title: "Work")])
        #expect(sections[2].items == [TaskListOptions.Item(id: "filter:urgent", title: "Urgent")])

        let hidden = TaskListOptions.sections(projects: snapshot.projects, filters: snapshot.filters, showContent: false)
        #expect(hidden[1].items.map(\.title) == [TasksWidgetCopy.projectFallback])
        #expect(hidden[2].items.map(\.title) == [TasksWidgetCopy.filterFallback])

        // No snapshot: the fixed lists alone, read through the real store.
        let group = try TemporaryGroup()
        let missing = try await TaskListOptions(store: group.store).results().sections
        #expect(missing.flatMap(\.items).map(\.value) == ["today", "tomorrow", "next7", "all"])
        try group.store.write(file())
        let withoutMeta = try await TaskListOptions(store: group.store).results().sections
        #expect(withoutMeta.flatMap(\.items).map(\.value) == ["today", "tomorrow", "next7", "all"])
        try group.store.write(sampleMeta())
        let written = try await TaskListOptions(store: group.store).results().sections
        let values = written.flatMap(\.items).map(\.value)
        #expect(values == ["today", "tomorrow", "next7", "all", "project:work", "filter:urgent"])
    }

    @Test("oversized legacy Tasks bytes stay on disk but neither the timeline nor picker accepts them")
    func oversizedSnapshot() async throws {
        let group = try TemporaryGroup()
        try group.store.write(sampleMeta())
        try group.store.write(file())
        let url = group.folder.appendingPathComponent(TasksSnapshot.fileName)
        let limit = try #require(TasksSnapshot.byteLimit)
        // Keep valid JSON: without the byte cap both readers would accept it.
        var bytes = try Data(contentsOf: url)
        bytes.append(Data(repeating: 0x20, count: limit + 1 - bytes.count))
        try bytes.write(to: url)

        let snapshot = group.store.read(TasksSnapshot.self)
        #expect(state(entry("project:work", file: snapshot)) == "noSnapshot")
        let options = try await TaskListOptions(store: group.store).results().sections.flatMap(\.items).map(\.value)
        #expect(options == ["today", "tomorrow", "next7", "all"])
        #expect(try url.resourceValues(forKeys: [.fileSizeKey]).fileSize == limit + 1)
    }

    @Test("a picker shows a name as is, not looked up again as a key")
    func verbatimTitles() {
        let german = Locale(identifier: "de")
        var keyed = LocalizedStringResource(stringLiteral: "Today")
        keyed.locale = german
        #expect(String(localized: keyed) == "Heute")
        for name in ["Today", "Heute", "50% done"] {
            var shown = LocalizedStringResource.verbatim(name)
            shown.locale = german
            #expect(String(localized: shown) == name)
        }
    }

    @Test("a project list draws its rows under the project's name and colour")
    func projectContent() throws {
        let project = try #require(page(entry("project:work", file: .found(file()))))
        #expect(project.openRows.map(\.id) == ["t2"])
        #expect(project.title == "Work")
        #expect(project.scope == TaskListScope(
            selection: .project(id: "work"), name: "Work", color: "#ff0000", isGone: false
        ))
        #expect(project.key == .all)
        let filter = try #require(page(entry("filter:urgent", file: .found(file()))))
        #expect(filter.openRows.map(\.id) == ["t2"])
        #expect(filter.title == "Urgent")
    }

    @Test("new privacy settings hide names before the Tasks snapshot is rewritten")
    func privacySettingPrecedesSnapshotRewrite() throws {
        let old = SnapshotRead.found(file())
        let project = try #require(page(entry("project:work", file: old, showContent: false)))
        let filter = try #require(page(entry("filter:urgent", file: old, showContent: false)))
        #expect(project.title == TasksWidgetCopy.projectFallback)
        #expect(filter.title == TasksWidgetCopy.filterFallback)
        #expect(!project.showContent)
        #expect(!filter.showContent)
    }

    @Test("a project or filter missing from the snapshot is gone and keeps its configuration; back, it lists again")
    func goneThenBack() throws {
        let archived = file(projects: [], filters: [])
        var gone = archived
        gone.lists["project:work"] = nil
        gone.days[0].lists["filter:urgent"] = nil
        let project = entry("project:work", file: .found(gone))
        #expect(project.list == .project(id: "work"))
        #expect(page(project)?.scope?.isGone == true)
        #expect(page(project)?.scope?.goneMessage == TasksWidgetCopy.projectGone)
        #expect(page(project)?.title == TasksWidgetCopy.projectFallback)
        #expect(page(entry("filter:urgent", file: .found(gone)))?.scope?.goneMessage == TasksWidgetCopy.filterGone)

        let back = entry("project:work", file: .found(file()))
        #expect(page(back)?.scope?.isGone == false)
        #expect(page(back)?.openRows.map(\.id) == ["t2"])
    }

    @Test("without a snapshot, or with one from before project lists, a project widget waits for the app")
    func missingOrOlderSnapshot() {
        let missing = entry("project:work", file: .missing)
        #expect(missing.list == .project(id: "work"))
        #expect(state(missing) == "noSnapshot")
        var older = file()
        older.projects = nil
        older.filters = nil
        #expect(state(entry("project:work", file: .found(older))) == "stale")
        #expect(state(entry("filter:urgent", file: .found(older))) == "stale")
        #expect(page(entry("today", file: .found(older))) != nil, "a tab list still draws")
    }

    @Test("showCompleted adds the done rows after the open ones under the page's Completed header")
    func showCompleted() throws {
        let off = try #require(page(entry("project:work", file: .found(file()))))
        #expect(off.rows.map(\.id) == ["t2"])
        let shown = try #require(page(entry("project:work", file: .found(file()), showCompleted: true)))
        #expect(shown.rows.map(\.id) == ["t2", "t3"])
        #expect(shown.header(before: 1)?.title == TasksCopy.completedGroup)
        #expect(shown.header(before: 0) == nil)
        #expect(off.header(before: 1) == nil)
        #expect(TaskWidgetRow(row: row("Work done", done: true), page: shown).dueDescription == TasksCopy.doneGroup)
    }

    @Test("VoiceOver reads a project's name in the header, except where a locked device redacts it")
    func headerAccessibility() throws {
        let project = try #require(page(entry("project:work", file: .found(file()))))
        #expect(TasksWidgetView.accessibilityTitle(project, redactions: []) == "Work")
        #expect(TasksWidgetView.accessibilityTitle(project, redactions: .privacy).isEmpty)
        let today = try #require(page(entry("today", file: .found(file()))))
        #expect(TasksWidgetView.accessibilityTitle(today, redactions: .privacy) == TasksCopy.tabToday)
    }
}
