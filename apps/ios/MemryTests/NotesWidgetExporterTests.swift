import Foundation
import MemryCore
import Testing

@testable import Memry

// #4928. The Notes exporter through a real vault and the real core: Recent is
// the Notes page sorted by modified date, Bookmarks keep the user's order, a
// folder or tag a placed widget is set to gets its list and no other does,
// and with the content switch off no byte of the app group holds a title, a
// folder name or a tag name.

private let folderA = "Widget secret folder"
private let folderB = "Widget other folder"
private let tagName = "widgetsecrettag"

@MainActor
private struct SeededVault {
    let vault: Vault
    let keychain = TaskTestKeychain()
    let directory: URL
    /// Note ids by title.
    var ids: [String: String] = [:]

    var writer: NotesWriter { get throws { try vault.notesWriter(store: keychain) } }
}

/// Fourteen notes, more than a list carries: three in `folderA`, two in
/// `folderB`, two tagged; two bookmarks, then a journal day.
@MainActor
private func seed(vaultId: String = "vault-notes-test") throws -> SeededVault {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent("widget-notes-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    var seeded = SeededVault(vault: try Vault.open(vaultId: vaultId, directory: directory.path),
                             directory: directory)
    let writer = try seeded.writer
    try writer.createFolder(path: folderA, icon: "📁")
    try writer.createFolder(path: folderB, icon: nil)
    for index in 1 ... 14 {
        let folder = index <= 3 ? folderA : index <= 5 ? folderB : nil
        let title = "Widget secret note \(index)"
        let id = try writer.create(title: title, folderPath: folder)
        seeded.ids[title] = id
        if index.isMultiple(of: 7) { try writer.setTags(id: id, tags: [tagName]) }
    }
    _ = try writer.toggleBookmark(itemType: "note", itemId: try #require(seeded.ids["Widget secret note 9"]))
    _ = try writer.toggleBookmark(itemType: "note", itemId: try #require(seeded.ids["Widget secret note 2"]))
    let journal = try seeded.vault.journal(store: seeded.keychain)
    _ = try journal.editDay(
        date: "2027-01-15",
        edit: .insertParagraph(afterBlockId: nil, text: "A day", newBlockId: UUID().uuidString.lowercased())
    )
    let day = try #require(try journal.entryId(date: "2027-01-15"))
    _ = try writer.toggleBookmark(itemType: "journal", itemId: day)
    return seeded
}

@MainActor
private func write(
    _ seeded: SeededVault, to group: TemporaryGroup, sources: Set<NoteSource>? = [], showContent: Bool = true
) async -> NotesSnapshot? {
    let (discovered, signal) = AsyncStream<Void>.makeStream()
    let writer = WidgetSnapshotWriter(
        vault: seeded.vault,
        secureStore: seeded.keychain,
        exporters: [WidgetMetaExporter(), NotesWidgetExporter()],
        files: group.store,
        executor: CoreExecutor(label: "notes-widget-exporter-tests"),
        device: { WidgetDeviceSettings(features: .allOn, showContent: showContent) },
        reload: { _ in },
        now: { Date() },
        discover: {
            signal.yield(())
            return sources.map { WidgetPlacements(notes: .init(noteSources: $0)) }
        }
    )
    await writer.write()
    var events = discovered.makeAsyncIterator()
    _ = await events.next()
    await writer.write()
    signal.finish()
    return group.store.read(NotesSnapshot.self).value
}

/// What the widget draws for `source`, as its timeline resolves it.
private func page(_ file: NotesSnapshot, _ source: NoteSource, showContent: Bool = true) -> NotesPage? {
    let meta = WidgetMeta(
        vaultId: file.vaultId, writtenAt: file.writtenAt, features: .allOn, calendarWeekStartsOn: 1,
        accentHex: "#6366f1", showContent: showContent
    )
    let entry = NotesTimeline.entry(source, file: .found(file), meta: .found(meta), at: file.writtenAt)
    if case let .content(page) = entry.state { return page }
    return nil
}

@MainActor
@Suite("Notes widget exporter")
struct NotesWidgetExporterTests {
    @Test("Recent is the Notes page sorted by modified date, first 12")
    func recentIsThePage() async throws {
        let seeded = try seed()
        defer { try? FileManager.default.removeItem(at: seeded.directory) }
        let group = try TemporaryGroup()

        let file = try #require(await write(seeded, to: group))

        let list = try seeded.vault.notes().list()
        let expected = BrowseSort.modifiedNewest.sorted(list).prefix(12)
        #expect(file.recent.ids == expected.map(\.id))
        #expect(file.recent.ids == list.prefix(12).map(\.id))
        #expect(file.recent.count == 14)
        let shown = try #require(page(file, .recent))
        #expect(shown.rows.map(NotesWidgetRow.title) == expected.map(\.title))
        let shownFolders = shown.rows.map(\.folder)
        #expect(shownFolders == expected.map(\.folderPath))
        #expect(shownFolders.contains(folderA))
    }

    @Test("Bookmarks keep the user's order, and a journal day opens its day")
    func favoritesKeepTheirOrder() async throws {
        let seeded = try seed()
        defer { try? FileManager.default.removeItem(at: seeded.directory) }
        let group = try TemporaryGroup()

        let file = try #require(await write(seeded, to: group))

        let shown = try #require(page(file, .favorites))
        #expect(shown.count == 3)
        #expect(shown.rows.map(\.target) == [
            .note(id: try #require(seeded.ids["Widget secret note 9"])),
            .note(id: try #require(seeded.ids["Widget secret note 2"])),
            .journal(date: "2027-01-15")
        ])
        #expect(shown.rows.first?.title == "Widget secret note 9")
        let day = try #require(shown.rows.last)
        #expect(NotesWidgetRow.url(day, vaultId: file.vaultId).absoluteString.contains("journal/2027-01-15"))
    }

    @Test("a placed folder and tag get their lists; an unplaced one does not")
    func placedSourcesGetLists() async throws {
        let seeded = try seed()
        defer { try? FileManager.default.removeItem(at: seeded.directory) }
        let group = try TemporaryGroup()
        let folder = NoteSource.folder(path: folderA)
        let tag = NoteSource.tag(name: tagName)

        let before = try #require(await write(seeded, to: group))
        #expect(page(before, folder)?.availability == .notLoaded)
        #expect(page(before, folder)?.message == "Open Memry to load this folder")

        let file = try #require(await write(seeded, to: group, sources: [folder, tag, .recent]))

        let list = try seeded.vault.notes().list()
        let inFolder = BrowseSort.modifiedNewest.sorted(list.filter { $0.folderPath == folderA })
        let shown = try #require(page(file, folder))
        #expect(shown.availability == .listed)
        #expect(shown.title == folderA)
        #expect(shown.emoji == "📁")
        #expect(shown.rows.map(\.target) == inFolder.map { .note(id: $0.id) })
        let tagged = try #require(page(file, tag))
        #expect(tagged.title == "#" + tagName)
        #expect(Set(tagged.rows.map(NotesWidgetRow.title)) == ["Widget secret note 7", "Widget secret note 14"])
        #expect(page(file, .folder(path: folderB))?.availability == .notLoaded)
        #expect(file.lists.count == 2)
    }

    @Test("an emptied folder stays listed; a deleted folder and a removed tag are gone")
    func emptiedAndGone() async throws {
        let seeded = try seed()
        defer { try? FileManager.default.removeItem(at: seeded.directory) }
        let group = try TemporaryGroup()
        let writer = try seeded.writer
        let path = "Removed folder"
        let missing = NoteSource.folder(path: path)
        let sources: Set<NoteSource> = [.folder(path: folderA), .tag(name: tagName), missing]
        try writer.createFolder(path: path, icon: nil)
        let before = try #require(await write(seeded, to: group, sources: sources))
        for source in sources { try #require(before.lists[source.id] != nil) }
        _ = try writer.deleteFolder(path: path)
        for index in 1 ... 3 { try writer.delete(id: try #require(seeded.ids["Widget secret note \(index)"])) }
        for index in [7, 14] {
            try writer.setTags(id: try #require(seeded.ids["Widget secret note \(index)"]), tags: [])
        }

        let file = try #require(await write(seeded, to: group, sources: sources))
        #expect(file.removalsVerified == true)
        #expect(Set(file.gone) == [missing.id, NoteSource.tag(name: tagName).id])

        let emptied = try #require(page(file, .folder(path: folderA)))
        #expect(emptied.availability == .listed)
        #expect(emptied.message == "No notes yet.")
        #expect(page(file, .tag(name: tagName))?.message == "This tag is no longer available")
        #expect(page(file, missing)?.message == "This folder is no longer available")
    }

    @Test("a folder and tag seen only in the previous vault are neither listed nor gone after discovery or failure")
    func foreignSourcesAreNotGone() async throws {
        let previous = try seed(vaultId: "previous-notes-vault")
        defer { try? FileManager.default.removeItem(at: previous.directory) }
        let seeded = try seed()
        defer { try? FileManager.default.removeItem(at: seeded.directory) }
        let group = try TemporaryGroup()
        let path = "Never made"
        let tag = "previous-private-tag"
        let writer = try previous.writer
        try writer.createFolder(path: path, icon: nil)
        let id = try writer.create(title: "Previous private note", folderPath: path)
        try writer.setTags(id: id, tags: [tag])
        let foreign: Set<NoteSource> = [.folder(path: path), .tag(name: tag)]
        let old = try #require(await write(previous, to: group, sources: foreign))
        for source in foreign { try #require(old.lists[source.id]?.ids == [id]) }

        let local = NoteSource.folder(path: folderA)
        for placements: Set<NoteSource>? in [foreign.union([local]), nil] {
            let file = try #require(await write(seeded, to: group, sources: placements))
            #expect(file.vaultId == seeded.vault.id())
            #expect(file.lists[local.id]?.count == 3)
            for source in foreign {
                #expect(file.lists[source.id] == nil)
                #expect(!file.gone.contains(source.id))
                #expect(page(file, source)?.availability == .notLoaded)
            }
            let bytes = try group.allBytes()
            for value in [path, tag, id, "Previous private note"] {
                #expect(bytes.range(of: Data(value.utf8)) == nil)
            }
        }
    }

    @Test("content off: no title, folder name or tag name reaches the app group")
    func contentOffWritesNoNames() async throws {
        let seeded = try seed()
        defer { try? FileManager.default.removeItem(at: seeded.directory) }
        let group = try TemporaryGroup()

        let sources: Set<NoteSource> = [.folder(path: folderA), .tag(name: tagName), .folder(path: "Never made")]
        _ = try #require(await write(seeded, to: group, sources: sources))
        let file = try #require(await write(seeded, to: group, sources: sources, showContent: false))

        let bytes = try Data(contentsOf: group.root.appendingPathComponent("widgets/\(NotesSnapshot.fileName)"))
        let text = try #require(String(bytes: bytes, encoding: .utf8))
        for secret in ["Widget secret", "Widget other", tagName, "📁", "Never made", "folder:", "tag:"] {
            #expect(!text.contains(secret), "notes.json holds \(secret)")
        }
        #expect(file.folders == nil && file.tags == nil && file.lists.isEmpty && file.gone.isEmpty)
        #expect(NoteSourceOptions.sections(file).map(\.title) == [nil])
        let hidden = try #require(page(file, .folder(path: folderA), showContent: false))
        #expect(hidden.availability == .contentHidden && hidden.isEmpty)
        #expect(hidden.title == "Folder")
        #expect(page(file, .recent, showContent: false)?.count == 14)
    }

    @Test("a placed tag stays listed when another note spells it another way, under its own name")
    func tagSpellings() async throws {
        let seeded = try seed()
        defer { try? FileManager.default.removeItem(at: seeded.directory) }
        let group = try TemporaryGroup()
        let writer = try seeded.writer
        try writer.setTags(id: try #require(seeded.ids["Widget secret note 1"]), tags: ["ünal"])
        let source = NoteSource.tag(name: "ünal")
        #expect(try #require(await write(seeded, to: group, sources: [source])).lists[source.id]?.count == 1)

        // The core now names the tag `Ünal`, the smaller spelling.
        try writer.setTags(id: try #require(seeded.ids["Widget secret note 2"]), tags: ["Ünal"])
        let file = try #require(await write(seeded, to: group, sources: [source]))

        #expect(file.tags?.map(\.name).contains("ünal") == false)
        let shown = try #require(page(file, source))
        #expect(shown.availability == .listed && shown.count == 2)
        #expect(shown.title == "#ünal")
    }

    @Test("a failed read of the placed widgets keeps the lists the last file holds")
    func placementReadFailure() async throws {
        let seeded = try seed()
        defer { try? FileManager.default.removeItem(at: seeded.directory) }
        let group = try TemporaryGroup()
        let path = "Removed before discovery failed"
        let removed = NoteSource.folder(path: path)
        let sources: Set<NoteSource> = [.folder(path: folderA), .tag(name: tagName), removed]
        try seeded.writer.createFolder(path: path, icon: nil)
        let before = try #require(await write(seeded, to: group, sources: sources))
        for source in sources { try #require(before.lists[source.id] != nil) }
        _ = try seeded.writer.deleteFolder(path: path)
        try seeded.writer.delete(id: try #require(seeded.ids["Widget secret note 1"]))

        let file = try #require(await write(seeded, to: group, sources: nil))

        #expect(page(file, .folder(path: folderA))?.count == 2)
        #expect(page(file, .tag(name: tagName))?.count == 2)
        #expect(page(file, removed)?.availability == .gone)
        #expect(file.removalsVerified == true)
        let reopened = try #require(await write(seeded, to: group, sources: nil))
        #expect(page(reopened, removed)?.availability == .gone)
        let unread = await WidgetPlacements.read { throw CancellationError() }
        #expect(unread == nil)
    }
}
