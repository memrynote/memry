import AppIntents
import Foundation
import MemryCore
import Synchronization
import Testing

@testable import Memry

// #4922. The writer through the real file store in a temporary directory, with
// an exporter that counts its builds and can be held part way.

private struct CountFile: WidgetSnapshotFile, Equatable {
    static let fileName = "count.json"
    static let supportedSchema = 1
    var schema = 1
    var vaultId: String
    var writtenAt: Date
    var count: Int
}

/// Builds `CountFile` with whatever `value` holds, counting builds. With a
/// gate it parks the core queue inside `build` until the test opens it.
private final class CountingExporter: WidgetSnapshotExporter, @unchecked Sendable {
    let kinds = ["memry.test"]
    let carriesContent = true
    let value = Mutex(1)
    let builds = Mutex(0)
    let entered = DispatchSemaphore(value: 0)
    let gate: DispatchSemaphore?

    init(gated: Bool = false) {
        gate = gated ? DispatchSemaphore(value: 0) : nil
    }

    func build(_ context: WidgetExportContext) throws -> CountFile {
        builds.withLock { $0 += 1 }
        entered.signal()
        gate?.wait()
        return CountFile(vaultId: "vault-1", writtenAt: context.now, count: value.withLock { $0 })
    }

    /// Waits off the main actor until a build has started.
    func waitForBuild() async {
        await withCheckedContinuation { continuation in
            DispatchQueue.global().async {
                self.entered.wait()
                continuation.resume()
            }
        }
    }
}

@MainActor
private final class Reloads {
    var kinds: [String] = []
}

@MainActor
private final class WidgetContentSetting {
    var isOn = false
}

@MainActor
private func realWriter(
    _ vault: TasksTestVault,
    group: TemporaryGroup,
    showContent: @escaping @MainActor () -> Bool,
    discover: @escaping @MainActor () async -> Set<TaskListSelection>? = { nil },
    notes: WidgetPlacements.Placed = .init(),
    reload: @escaping @MainActor () -> Void = {}
) -> WidgetSnapshotWriter {
    WidgetSnapshotWriter(
        vault: vault.vault, secureStore: TaskTestKeychain(),
        exporters: [WidgetMetaExporter(), TasksWidgetExporter(defaultsSuite: vault.defaultsSuite), NotesWidgetExporter()],
        files: group.store, executor: CoreExecutor(label: "widget-real-writer-tests"),
        device: { WidgetDeviceSettings(features: .allOn, showContent: showContent()) },
        reload: { _ in reload() }, now: { TasksTestVault.referenceNow },
        discover: { await discover().map { WidgetPlacements(notes: notes, taskLists: $0) } }
    )
}

@MainActor
private func writer(
    _ exporter: CountingExporter,
    group: TemporaryGroup,
    reloads: Reloads = Reloads(),
    sleep: @escaping @Sendable (Duration) async throws -> Void = { _ in try Task.checkCancellation() }
) -> WidgetSnapshotWriter {
    WidgetSnapshotWriter(
        vault: Vault(noHandle: Vault.NoHandle()),
        secureStore: TaskTestKeychain(),
        exporters: [exporter],
        files: group.store,
        executor: CoreExecutor(label: "widget-writer-tests"),
        device: { WidgetDeviceSettings(features: .allOn, showContent: true) },
        reload: { reloads.kinds.append($0) },
        sleep: sleep
    )
}

@MainActor
@Suite("Widget snapshot writer")
struct WidgetSnapshotWriterTests {
    @Test("a write that changes a file reloads the kinds that read it; an unchanged one reloads nothing")
    func reloadsOnlyOnChange() async throws {
        let group = try TemporaryGroup()
        let exporter = CountingExporter()
        let reloads = Reloads()
        let writer = writer(exporter, group: group, reloads: reloads)

        await writer.write()
        #expect(group.store.read(CountFile.self).value?.count == 1)
        #expect(reloads.kinds == ["memry.test"])

        await writer.write()
        #expect(reloads.kinds == ["memry.test"])

        exporter.value.withLock { $0 = 2 }
        await writer.write()
        #expect(group.store.read(CountFile.self).value?.count == 2)
        #expect(reloads.kinds == ["memry.test", "memry.test"])
    }

    @Test("requests made before a run starts are one run")
    func requestsCollapse() async throws {
        let group = try TemporaryGroup()
        let exporter = CountingExporter()
        let writer = writer(exporter, group: group)

        writer.request()
        writer.request()
        await writer.request().value

        #expect(exporter.builds.withLock { $0 } == 1)
    }

    @Test("requests made while a run is out are one more run, with the newest values")
    func requestsDuringARunAreOneMore() async throws {
        let group = try TemporaryGroup()
        let exporter = CountingExporter(gated: true)
        let writer = writer(exporter, group: group)

        let run = writer.request()
        await exporter.waitForBuild()
        exporter.value.withLock { $0 = 7 }
        writer.request()
        writer.request()
        exporter.gate?.signal()
        exporter.gate?.signal()
        await run.value

        #expect(exporter.builds.withLock { $0 } == 2)
        #expect(group.store.read(CountFile.self).value?.count == 7)
    }

    @Test("a clear retires the writer, also part way through a run")
    func clearRetiresTheWriter() async throws {
        let group = try TemporaryGroup()
        let exporter = CountingExporter(gated: true)
        let writer = writer(exporter, group: group)

        let run = writer.request()
        await exporter.waitForBuild()
        try group.store.clear()
        exporter.gate?.signal()
        await run.value
        #expect(!FileManager.default.fileExists(atPath: group.folder.path), "a run from before the clear wrote")

        await writer.write()
        #expect(exporter.builds.withLock { $0 } == 1, "a retired writer ran its exporters")
        #expect(!FileManager.default.fileExists(atPath: group.folder.path))
    }

    @Test("the pre-write hook runs before each export")
    func prepareRunsFirst() async throws {
        let group = try TemporaryGroup()
        let exporter = CountingExporter()
        let writer = writer(exporter, group: group)
        writer.prepare = { exporter.value.withLock { $0 = 42 } }

        await writer.write()

        #expect(group.store.read(CountFile.self).value?.count == 42)
    }

    @Test("a vault switch does not copy the previous vault's installed choices into the app group")
    func installedChoicesAfterSwitch() async throws {
        let group = try TemporaryGroup()
        let a = try TasksTestVault(vaultId: "widget-vault-a")
        let b = try TasksTestVault(vaultId: "widget-vault-b")
        defer {
            try? FileManager.default.removeItem(at: a.directory)
            try? FileManager.default.removeItem(at: b.directory)
        }
        let project = try a.project("Vault A project")
        let config = SavedFilterConfig(filters: TaskFilterSpec(), sort: TaskSortSpec(), starred: nil)
        let filter = try a.tasks.createSavedFilter(name: "Vault A filter", configJson: config.json, expressionJson: nil)
        let foreign: Set<TaskListSelection> = [.project(id: project), .filter(id: filter)]
        let oldNotes = try a.vault.notesWriter(store: TaskTestKeychain())
        let oldFolder = "Previous vault private folder"
        let oldTag = "previous-vault-private-tag"
        let oldNote = try oldNotes.create(title: "Previous vault private note", folderPath: oldFolder)
        try oldNotes.setTags(id: oldNote, tags: [oldTag])
        let currentNotes = try b.vault.notesWriter(store: TaskTestKeychain())
        let currentFolder = "Current vault private folder"
        let currentTag = "current-vault-private-tag"
        let currentTitle = "Current vault private note"
        try currentNotes.createFolder(path: currentFolder, icon: nil)
        let currentNote = try currentNotes.create(title: currentTitle, folderPath: currentFolder)
        try currentNotes.setTags(id: currentNote, tags: [currentTag])
        let oldSources: Set<NoteSource> = [.folder(path: oldFolder), .tag(name: oldTag)]
        let currentSources: Set<NoteSource> = [.folder(path: currentFolder), .tag(name: currentTag)]
        let installed = WidgetPlacements.Placed(noteSources: oldSources.union(currentSources), notes: [oldNote, currentNote])
        let notesURL = group.folder.appendingPathComponent(NotesSnapshot.fileName)
        await realWriter(a, group: group, showContent: { true }).write()
        #expect(try group.allBytes().range(of: Data(project.utf8)) != nil)
        #expect(try Data(contentsOf: notesURL).range(of: Data(oldNote.utf8)) != nil)

        WidgetSnapshots.clear(group.store)
        let archivedId = try b.project("Vault B archived")
        _ = try b.tasks.setProjectArchived(id: archivedId, archived: true)
        let archived = TaskListSelection.project(id: archivedId)
        let (published, signal) = AsyncStream<Void>.makeStream()
        defer { signal.finish() }
        let content = WidgetContentSetting()
        let writer = realWriter(
            b, group: group, showContent: { content.isOn }, discover: { foreign.union([archived]) }, notes: installed
        ) {
            if group.store.read(TasksSnapshot.self).value?.missingInstalledLists?.contains(archived.id) == true {
                signal.yield(())
            }
        }
        await writer.write()
        var events = published.makeAsyncIterator()
        _ = await events.next()
        let bytes = try group.allBytes()
        #expect(bytes.range(of: Data(project.utf8)) == nil)
        #expect(bytes.range(of: Data(filter.utf8)) == nil)
        let file = group.store.read(TasksSnapshot.self)
        let meta = group.store.read(WidgetMeta.self)
        #expect(file.value?.vaultId == b.vault.id())
        #expect(meta.value?.showContent == false)
        let hidden = try Data(contentsOf: notesURL)
        for privateValue in [oldNote, oldFolder, oldTag, currentTitle, currentFolder, currentTag] {
            #expect(hidden.range(of: Data(privateValue.utf8)) == nil)
        }
        #expect(group.store.read(NotesSnapshot.self).value?.pinned?[currentNote] != nil)

        content.isOn = true
        await writer.write()
        let visible = try Data(contentsOf: notesURL)
        for foreignValue in [oldNote, oldFolder, oldTag] {
            #expect(visible.range(of: Data(foreignValue.utf8)) == nil)
        }
        let current = try #require(group.store.read(NotesSnapshot.self).value)
        #expect(current.pinned?[currentNote]?.title == currentTitle)
        for source in currentSources { #expect(current.lists[source.id]?.ids == [currentNote]) }
        #expect(NoteTimeline.card(oldNote, file: current, showContent: true).status == .notLoaded)
        for source in oldSources {
            #expect(NotesTimeline.page(source, file: current, showContent: true).availability == .notLoaded)
        }

        try currentNotes.delete(id: currentNote)
        _ = try currentNotes.deleteFolder(path: currentFolder)
        await writer.write()
        await writer.write()
        let removed = try #require(group.store.read(NotesSnapshot.self).value)
        #expect(NoteTimeline.card(currentNote, file: removed, showContent: true).status == .missing)
        for source in currentSources {
            #expect(NotesTimeline.page(source, file: removed, showContent: true).availability == .gone)
        }

        // A new writer starts with the app-group bytes and no in-memory evidence.
        let reopened = realWriter(b, group: group, showContent: { true })
        await reopened.write()
        let restored = try #require(group.store.read(NotesSnapshot.self).value)
        #expect(NoteTimeline.card(currentNote, file: restored, showContent: true).status == .missing)
        for source in currentSources {
            #expect(NotesTimeline.page(source, file: restored, showContent: true).availability == .gone)
        }
        #expect(NoteTimeline.card(oldNote, file: restored, showContent: true).status == .notLoaded)
        for source in oldSources {
            #expect(NotesTimeline.page(source, file: restored, showContent: true).availability == .notLoaded)
        }

        // A hidden writer can keep a confirmed pin ID, but not source names.
        let hiddenWriter = realWriter(b, group: group, showContent: { false })
        await hiddenWriter.write()
        let hiddenRestored = try #require(group.store.read(NotesSnapshot.self).value)
        #expect(NoteTimeline.card(currentNote, file: hiddenRestored, showContent: false).status == .missing)
        let hiddenAfterReopen = try Data(contentsOf: notesURL)
        for privateValue in [oldNote, oldFolder, oldTag, currentTitle, currentFolder, currentTag] {
            #expect(hiddenAfterReopen.range(of: Data(privateValue.utf8)) == nil)
        }

        // Simulate an interrupted clear: the new vault inherits the old file, not its provenance.
        let switchedGroup = try TemporaryGroup()
        try switchedGroup.store.write(restored)
        let (returned, done) = AsyncStream<Void>.makeStream()
        defer { done.finish() }
        let switched = realWriter(a, group: switchedGroup, showContent: { true }, discover: { foreign }, notes: installed) {
            if switchedGroup.store.read(NotesSnapshot.self).value?.pinned?[oldNote] != nil { done.yield(()) }
        }
        await switched.write()
        var switchedEvents = returned.makeAsyncIterator()
        _ = await switchedEvents.next()
        let switchedBytes = try Data(contentsOf: switchedGroup.folder.appendingPathComponent(NotesSnapshot.fileName))
        for foreignValue in [currentNote, currentFolder, currentTag] {
            #expect(switchedBytes.range(of: Data(foreignValue.utf8)) == nil)
        }
        for selection in foreign.union([archived]) {
            let entry = TasksTimeline.entry(selection, file: file, meta: meta, at: TasksTestVault.referenceNow)
            #expect(entry.list == selection)
            if case let .content(page) = entry.state {
                #expect(page.scope?.isOmitted == foreign.contains(selection))
                #expect(page.scope?.isGone == (selection == archived))
            } else {
                Issue.record("the configured list did not resolve to a scoped state")
            }
        }
    }

    @Test("a recreated writer does not treat legacy removal markers as ownership evidence")
    func legacyNotesRemovalMarkersStayUnverified() async throws {
        let group = try TemporaryGroup()
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let source = NoteSource.folder(path: "Unverified legacy folder")
        let tag = NoteSource.tag(name: "unverified-legacy-tag")
        let noteId = "unverified-legacy-pin"
        let legacy = """
            {"schema":1,"vaultId":"\(vault.vault.id())","writtenAt":"2026-01-14T12:00:00Z",
             "recent":{"ids":[],"count":0},"favorites":[],"favoriteCount":0,"lists":{},"notes":{},
             "gone":["\(source.id)","\(tag.id)"],"pinned":{"\(noteId)":{"state":"missing"}}}
            """
        try FileManager.default.createDirectory(at: group.folder, withIntermediateDirectories: true)
        let url = group.folder.appendingPathComponent(NotesSnapshot.fileName)
        try Data(legacy.utf8).write(to: url)
        let original = try #require(group.store.read(NotesSnapshot.self).value)
        #expect(original.gone == [source.id, tag.id])
        #expect(original.pinned?[noteId]?.state == .missing)

        await realWriter(vault, group: group, showContent: { true }).write()
        let updated = try #require(group.store.read(NotesSnapshot.self).value)
        #expect(NotesTimeline.page(source, file: updated, showContent: true).availability == .notLoaded)
        #expect(NotesTimeline.page(tag, file: updated, showContent: true).availability == .notLoaded)
        #expect(NoteTimeline.card(noteId, file: updated, showContent: true).status == .notLoaded)
        let bytes = try Data(contentsOf: url)
        for id in [source.id, tag.id, noteId] { #expect(bytes.range(of: Data(id.utf8)) == nil) }
    }

    @Test("Show Content off updates disk before and during paused WidgetKit discovery")
    func contentOffDoesNotWaitForDiscovery() async throws {
        let group = try TemporaryGroup()
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let projectName = "Private fixture project"
        let taskName = "Private fixture task"
        let noteName = "Private fixture note"
        let notes = try vault.vault.notesWriter(store: TaskTestKeychain())
        let note = try notes.create(title: noteName, folderPath: nil)
        try notes.setIconWithColor(id: note, icon: "icon:Book01Icon", iconColor: "coral")
        let project = try vault.project(projectName)
        _ = try vault.task(taskName, project: project)
        let archivedId = try vault.project("Archived fixture")
        _ = try vault.tasks.setProjectArchived(id: archivedId, archived: true)
        let archived = TaskListSelection.project(id: archivedId)
        await realWriter(vault, group: group, showContent: { true }).write()
        #expect(try group.allBytes().range(of: Data(taskName.utf8)) != nil)
        #expect(group.store.read(NotesSnapshot.self).value?.notes[note]?.iconColor == "coral")

        let (entered, signal) = AsyncStream<Void>.makeStream()
        let (release, gate) = AsyncStream<Void>.makeStream()
        let (published, publication) = AsyncStream<Void>.makeStream()
        defer { signal.finish(); gate.finish(); publication.finish() }
        let content = WidgetContentSetting()
        let writer = realWriter(vault, group: group, showContent: { content.isOn }, discover: {
            signal.yield(())
            var permit = release.makeAsyncIterator()
            _ = await permit.next()
            return [archived]
        }, reload: {
            if group.store.read(TasksSnapshot.self).value?.missingInstalledLists?.contains(archived.id) == true {
                publication.yield(())
            }
        })
        let initial = writer.request()
        var starts = entered.makeAsyncIterator()
        _ = await starts.next()
        func hiddenOnDisk() throws -> Bool {
            let bytes = try group.allBytes()
            return group.store.read(WidgetMeta.self).value?.showContent == false
                && bytes.range(of: Data(projectName.utf8)) == nil
                && bytes.range(of: Data(taskName.utf8)) == nil
                && bytes.range(of: Data(noteName.utf8)) == nil
                && bytes.range(of: Data("icon:Book01Icon".utf8)) == nil
                && bytes.range(of: Data("coral".utf8)) == nil
        }
        let hiddenBeforeDiscovery = try hiddenOnDisk()
        #expect(hiddenBeforeDiscovery)
        if hiddenBeforeDiscovery {
            content.isOn = true
            await writer.write()
            #expect(try group.allBytes().range(of: Data(taskName.utf8)) != nil)
            content.isOn = false
            await writer.write()
            #expect(try hiddenOnDisk())
        }
        gate.finish()
        await initial.value
        var events = published.makeAsyncIterator()
        _ = await events.next()
        #expect(try hiddenOnDisk())
    }

    @Test("Note and Notes pickers obey meta before the Notes snapshot is rewritten")
    func notesPickersHonorMetaBeforeSnapshot() async throws {
        let group = try TemporaryGroup()
        let a = try TasksTestVault(vaultId: "widget-picker-a")
        let b = try TasksTestVault(vaultId: "widget-picker-b")
        defer {
            try? FileManager.default.removeItem(at: a.directory)
            try? FileManager.default.removeItem(at: b.directory)
        }
        let folder = "Picker private folder"
        let tag = "picker-private-tag"
        let notes = try a.vault.notesWriter(store: TaskTestKeychain())
        let note = try notes.create(title: "Picker private note", folderPath: folder)
        try notes.setTags(id: note, tags: [tag])
        await realWriter(a, group: group, showContent: { true }).write()

        var notePicker = NoteChoiceOptions()
        notePicker.store = group.store
        let sources = NoteSourceOptions(store: group.store)
        let fixed: Set<String> = [NoteSource.recentId, NoteSource.favoritesId]
        #expect(try await notePicker.results().sections.flatMap(\.items).map(\.value) == [note])
        let shown = try await sources.results().sections.flatMap(\.items).map(\.value)
        #expect(Set(shown) == fixed.union([NoteSource.folder(path: folder).id, NoteSource.tag(name: tag).id]))
        let url = group.folder.appendingPathComponent(NotesSnapshot.fileName)
        let previous = try Data(contentsOf: url)

        // Leave the real Notes file in place, as during the gap between exporters.
        for (vault, showContent) in [(a, false), (b, true)] {
            let writer = WidgetSnapshotWriter(
                vault: vault.vault, secureStore: TaskTestKeychain(), exporters: [WidgetMetaExporter()],
                files: group.store, executor: CoreExecutor(label: "widget-picker-meta-tests"),
                device: { .init(features: .allOn, showContent: showContent) }, reload: { _ in }
            )
            await writer.write()
            #expect(try Data(contentsOf: url) == previous)
            #expect(group.store.read(WidgetMeta.self).value?.vaultId == vault.vault.id())
            #expect(group.store.read(WidgetMeta.self).value?.showContent == showContent)
            #expect(try await notePicker.results().sections.flatMap(\.items).isEmpty)
            let current = try await sources.results().sections.flatMap(\.items).map(\.value)
            #expect(Set(current) == fixed)
        }
    }

    @Test("sync passes in a burst write once, after the debounce")
    func syncPassesDebounce() async throws {
        let group = try TemporaryGroup()
        let exporter = CountingExporter()
        let waits = Mutex<[Duration]>([])
        let writer = writer(exporter, group: group) { duration in
            waits.withLock { $0.append(duration) }
            try Task.checkCancellation()
        }

        let first = writer.syncPassFinished()
        let second = writer.syncPassFinished()
        await first.value
        await second.value

        #expect(exporter.builds.withLock { $0 } == 1)
        #expect(waits.withLock { $0 }.allSatisfy { $0 == WidgetSnapshotWriter.syncDebounce })
        #expect(WidgetSnapshotWriter.syncDebounce >= .seconds(5) && WidgetSnapshotWriter.syncDebounce <= .seconds(10))

        let dropped = writer.syncPassFinished()
        writer.cancelPending()
        await dropped.value
        #expect(exporter.builds.withLock { $0 } == 1)
    }
}
