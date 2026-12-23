import Foundation
import MemryCore
import Testing
import AppIntents

@testable import Memry

// A real vault over the catalog limits. Check what reaches the app group,
// the extension picker, and timelines for choices the catalog cannot answer.

private struct Export {
    let bytes: Int
    let seconds: Double
    let lists: [TasksSnapshot.List]
}

/// 1000 tasks spread over `projects` projects and two weeks, a tenth done, and
/// `filters` saved filters; returns the written `tasks.json`'s size and the
/// export's time.
private func export(projects count: Int, filters: Int) async throws -> Export {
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
    let allProjects = try tasks.projects(includeArchived: false).map { TaskListSelection.project(id: $0.id) }
    let allFilters = try tasks.savedFilters().map { TaskListSelection.filter(id: $0.id) }
    let overLimit = count > TasksSnapshot.projectLimit
    let installedProject = overLimit ? try #require(allProjects.last) : nil
    let installedFilter = overLimit ? try #require(allFilters.last) : nil
    let dead: TaskListSelection? = if overLimit {
        .filter(id: try tasks.createSavedFilter(
            name: "Deleted filter", configJson: SavedFilterConfig(
                filters: TaskFilterSpec(), sort: TaskSortSpec(), starred: nil
            ).json, expressionJson: nil
        ))
    } else { nil }
    if case let .filter(id)? = dead { try tasks.deleteSavedFilter(id: id) }
    let context = WidgetExportContext(
        vault: vault,
        secureStore: TaskTestKeychain(),
        device: WidgetDeviceSettings(features: .allOn, showContent: true),
        now: TasksTestVault.referenceNow,
        installedTaskLists: Set([installedProject, installedFilter, dead].compactMap { $0 })
    )
    let clock = ContinuousClock()
    var file: TasksSnapshot?
    let exporter = TasksWidgetExporter(defaultsSuite: "tasks-scale-\(UUID().uuidString)")
    let elapsed = try clock.measure { file = try exporter.build(context) }
    let written = try #require(file)
    let group = try TemporaryGroup()
    try group.store.write(written)
    let bytes = try Data(contentsOf: group.folder.appendingPathComponent(TasksSnapshot.fileName)).count
    let lists = Array(written.lists.values) + written.days.flatMap(\.lists.values)
    if overLimit {
        let decoded = try #require(group.store.read(TasksSnapshot.self).value)
        let projects = try #require(decoded.projects).map { TaskListSelection.project(id: $0.id) }
        let filters = try #require(decoded.filters).map { TaskListSelection.filter(id: $0.id) }
        let project = try #require(installedProject), filter = try #require(installedFilter)
        #expect(projects == Array(allProjects.prefix(31)) + [project])
        #expect(filters == Array(allFilters.prefix(11)) + [filter])
        #expect(try !group.store.write(exporter.build(context)), "the same input produces identical bytes")

        let meta = sampleMeta(vaultId: vault.id())
        try group.store.write(meta)
        let options = try await TaskListOptions(store: group.store).results().sections.flatMap(\.items).map(\.value)
        #expect(options == ["today", "tomorrow", "next7", "all"] + (projects + filters).map(\.id))

        func scope(_ selection: TaskListSelection) throws -> TaskListScope {
            let entry = TasksTimeline.entry(selection, file: .found(decoded), meta: .found(meta), at: context.now)
            #expect(entry.list == selection)
            guard case let .content(page) = entry.state else { throw ExportTestError.noScope }
            return try #require(page.scope)
        }
        #expect(try !scope(project).isOmitted)
        #expect(try !scope(filter).isOmitted)
        let omitted = try scope(allFilters[11])
        #expect(omitted.isOmitted && !omitted.isGone)
        let deleted = try #require(dead)
        let removed = try scope(deleted)
        #expect(!removed.isGone && removed.isOmitted)
        #expect(try group.allBytes().range(of: Data(deleted.id.utf8)) == nil)
    }
    let seconds = Double(elapsed.components.seconds) + Double(elapsed.components.attoseconds) / 1e18
    return Export(bytes: bytes, seconds: seconds, lists: lists)
}

private enum ExportTestError: Error { case noScope }

@Suite("Tasks widget export at scale", .timeLimit(.minutes(10)))
struct TasksWidgetExportScaleTests {
    @Test("a large vault caps exported lists and preserves installed choices")
    func manyProjectsAndFilters() async throws {
        let baseline = try await export(projects: 1, filters: 0)
        let wide = try await export(projects: 48, filters: 21)
        let report = "baseline 1 project: \(baseline.lists.count) lists, \(baseline.bytes) B, "
            + String(format: "%.3f s", baseline.seconds)
            + "; 48 projects + 21 filters: \(wide.lists.count) lists, \(wide.bytes) B, "
            + String(format: "%.3f s", wide.seconds)
        Attachment.record(report, named: "tasks-export-scale.txt")
        #expect(wide.lists.count == 22 + 32 + 12 * TasksSnapshot.dayCount)
        #expect(wide.bytes < 512 * 1024, "the scaled fixture fits comfortably inside the byte cap")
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

/// The exporter's source, located from `#filePath`; absent on a device.
private let exporterSource = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("Memry/Features/Widgets/TasksWidgetExporter.swift")
