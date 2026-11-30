import Foundation
import MemryCore
import Testing

@testable import Memry

// #4924. The Tasks export's cost on a large vault. Every list is a question in
// one `Tasks.views` call, which reads the vault once, so 30 projects and 10
// saved filters (about 100 more lists) stay within twice the one-project
// export. The wall-clock times are recorded for the PR, never asserted: a CI
// runner's speed varies. Off the main actor, so the seeding does not hold up
// the suites that run on it.

private struct Export {
    let bytes: Int
    let seconds: Double
    let lists: Int
}

/// 1000 tasks spread over `projects` projects and two weeks, a tenth done, and
/// `filters` saved filters; returns the written `tasks.json`'s size and the
/// export's time.
private func export(projects count: Int, filters: Int) throws -> Export {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent("memry-scale-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let vault = try Vault.open(vaultId: "vault-scale", directory: directory.path)
    let tasks = try vault.tasks(store: TaskTestKeychain())
    let projects = try (0 ..< count).map {
        try tasks.createProject(
            draft: ProjectDraft(name: "Scale project \($0)", description: nil, color: nil, icon: nil, statuses: nil)
        )
    }
    for index in 0 ..< 1000 {
        let id = try tasks.create(input: NewTaskInput(
            title: "Scale task \(index)", projectId: projects[index % count], statusId: nil, parentId: nil,
            priority: Int64(index % 5), description: nil,
            dueDate: index % 5 == 0 ? nil : String(format: "2026-01-%02d", 10 + index % 14),
            dueTime: nil, startDate: nil, repeat: nil, repeatFrom: nil, tags: [], linkedNoteIds: [],
            linkedCanvasIds: [], sourceNoteId: nil, position: nil
        )).created.first ?? ""
        if index % 10 == 0 { _ = try tasks.complete(id: id, localNow: "2026-01-14T09:00:00") }
    }
    let priorities = ["urgent", "high", "medium", "low"]
    for index in 0 ..< filters {
        var spec = TaskFilterSpec()
        spec.priorities = [priorities[index % priorities.count]]
        spec.projectIds = [projects[index % count]]
        let config = SavedFilterConfig(filters: spec, sort: TaskSortSpec(), starred: nil)
        _ = try tasks.createSavedFilter(name: "Scale filter \(index)", configJson: config.json, expressionJson: nil)
    }
    let context = WidgetExportContext(
        vault: vault,
        secureStore: TaskTestKeychain(),
        device: WidgetDeviceSettings(features: .allOn, showContent: true),
        now: TasksTestVault.referenceNow
    )
    let clock = ContinuousClock()
    var file: TasksSnapshot?
    let elapsed = try clock.measure {
        file = try TasksWidgetExporter(defaultsSuite: "tasks-scale-\(UUID().uuidString)").build(context)
    }
    let written = try #require(file)
    let group = try TemporaryGroup()
    try group.store.write(written)
    let bytes = try Data(contentsOf: group.folder.appendingPathComponent(TasksSnapshot.fileName)).count
    let lists = written.lists.count + written.days.reduce(0) { $0 + $1.lists.count }
    let seconds = Double(elapsed.components.seconds) + Double(elapsed.components.attoseconds) / 1e18
    return Export(bytes: bytes, seconds: seconds, lists: lists)
}

@Suite("Tasks widget export at scale", .timeLimit(.minutes(10)))
struct TasksWidgetExportScaleTests {
    @Test("1000 tasks over 30 projects and 10 saved filters write under twice the bytes of one project")
    func manyProjectsAndFilters() throws {
        let baseline = try export(projects: 1, filters: 0)
        let wide = try export(projects: 30, filters: 10)
        let report = "baseline 1 project: \(baseline.lists) lists, \(baseline.bytes) B, "
            + String(format: "%.3f s", baseline.seconds)
            + "; 30 projects + 10 filters: \(wide.lists) lists, \(wide.bytes) B, "
            + String(format: "%.3f s", wide.seconds)
        Attachment.record(report, named: "tasks-export-scale.txt")
        #expect(wide.lists == baseline.lists + 29 + 10 * TasksSnapshot.dayCount)
        #expect(wide.bytes < 2 * baseline.bytes, "\(report)")
    }
}
