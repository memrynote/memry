import Foundation
import MemryCore
import Testing

@testable import Memry

// #4924. The Tasks export's cost on a large vault. Every list is a question in
// one `Tasks.views` call, which reads the vault once, and no list carries more
// rows than the largest widget draws. The file's size and the export's time
// grow with the projects and filters; both are recorded for the PR, never
// asserted: a CI runner's speed varies. Off the main actor, so the seeding
// does not hold up the suites that run on it.

private struct Export {
    let bytes: Int
    let seconds: Double
    let lists: [TasksSnapshot.List]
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
    let lists = Array(written.lists.values) + written.days.flatMap(\.lists.values)
    let seconds = Double(elapsed.components.seconds) + Double(elapsed.components.attoseconds) / 1e18
    return Export(bytes: bytes, seconds: seconds, lists: lists)
}

/// The exporter's source, located from `#filePath`; absent on a device.
private let exporterSource = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("Memry/Features/Widgets/TasksWidgetExporter.swift")

@Suite("Tasks widget export at scale", .timeLimit(.minutes(10)))
struct TasksWidgetExportScaleTests {
    @Test("1000 tasks over 30 projects and 10 saved filters: every list within the largest widget's rows")
    func manyProjectsAndFilters() throws {
        let baseline = try export(projects: 1, filters: 0)
        let wide = try export(projects: 30, filters: 10)
        let report = "baseline 1 project: \(baseline.lists.count) lists, \(baseline.bytes) B, "
            + String(format: "%.3f s", baseline.seconds)
            + "; 30 projects + 10 filters: \(wide.lists.count) lists, \(wide.bytes) B, "
            + String(format: "%.3f s", wide.seconds)
        Attachment.record(report, named: "tasks-export-scale.txt")
        #expect(wide.lists.count == baseline.lists.count + 29 + 10 * TasksSnapshot.dayCount)
        for list in baseline.lists + wide.lists {
            #expect(list.rows.count + list.done.count <= TasksSnapshot.rowLimit, "\(report)")
        }
        #expect(wide.lists.contains { $0.rows.count == TasksSnapshot.rowLimit && $0.doneCount > 0 })
    }

    @Test(
        "the export asks the core once, for every list",
        .enabled(if: FileManager.default.fileExists(atPath: exporterSource.path))
    )
    func oneCoreCall() throws {
        let source = try String(contentsOf: exporterSource, encoding: .utf8)
        #expect(source.components(separatedBy: "core.views(").count == 2)
        #expect(!source.contains("core.view("))
    }
}
