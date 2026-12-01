import Foundation
import MemryCore
import Testing

@testable import Memry

// #4929. The Note widget's part of `notes.json` through a real vault and the
// real core: a pinned note is `ok` with the core's 100-character preview,
// `notPulled` when its body is not here, `missing` once deleted, and a file
// note is `ok` whatever its body; the picker is the bookmarks then the recent
// notes; with the content switch off no byte of the app group holds a title,
// an excerpt or a picker.

private let secret = "Pinned secret"

@MainActor
private struct PinVault {
    let vault: Vault
    let keychain = TaskTestKeychain()
    let directory: URL

    var writer: NotesWriter { get throws { try vault.notesWriter(store: keychain) } }

    init() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("widget-note-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        vault = try Vault.open(vaultId: "vault-note-test", directory: directory.path)
    }

    /// A note with `body` as its one paragraph.
    func note(_ title: String, body: String?, folder: String? = nil) throws -> String {
        let id = try writer.create(title: title, folderPath: folder)
        if let body {
            let block = UUID().uuidString.lowercased()
            let edit = BlockEdit.insertParagraph(afterBlockId: nil, text: body, newBlockId: block)
            _ = try writer.editBlock(noteId: id, edit: edit)
        }
        return id
    }

    /// Removes the note's body from this device, as a note whose body was
    /// never pulled.
    func unpull(_ id: String) throws {
        try sql(
            """
            DELETE FROM yjs_updates WHERE doc_id IN ('\(id)', 'local.\(id)');
            DELETE FROM yjs_snapshots WHERE doc_id IN ('\(id)', 'local.\(id)');
            DELETE FROM note_bodies WHERE note_id = '\(id)';
            """
        )
    }

    func sql(_ statements: String) throws {
        try execute(statements, in: directory.appendingPathComponent(VaultFiles.dataDatabaseName).path)
    }
}

@MainActor
private func write(
    _ vault: PinVault, to group: TemporaryGroup, pinned: Set<String>?, showContent: Bool = true
) async -> NotesSnapshot? {
    await WidgetSnapshotWriter(
        vault: vault.vault,
        secureStore: vault.keychain,
        exporters: [WidgetMetaExporter(), NotesWidgetExporter()],
        files: group.store,
        executor: CoreExecutor(label: "note-widget-exporter-tests"),
        device: { WidgetDeviceSettings(features: .allOn, showContent: showContent) },
        reload: { _ in },
        now: { Date() },
        placed: { pinned.map { WidgetPlacements.Placed(notes: $0) } }
    ).write()
    return group.store.read(NotesSnapshot.self).value
}

/// What a Note widget set to `id` draws, as its timeline resolves it.
private func card(_ group: TemporaryGroup, _ id: String?) -> NoteCard? {
    let entry = NoteTimeline.entry(
        id, file: group.store.read(NotesSnapshot.self), meta: group.store.read(WidgetMeta.self), at: Date()
    )
    if case let .content(card) = entry.state { return card }
    return nil
}

@MainActor
@Suite("Note widget exporter", .serialized)
struct NoteWidgetExporterTests {
    @Test("a pinned note shows its title and the core's preview of its first 100 characters, and follows edits")
    func okNote() async throws {
        let vault = try PinVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let group = try TemporaryGroup()
        let body = String(repeating: "Walked to the lake and back. ", count: 8)
        try vault.writer.createFolder(path: "Widget folder", icon: nil)
        let id = try vault.note("\(secret) one", body: body, folder: "Widget folder")
        let short = try vault.note("Short", body: "First line.")
        _ = try vault.note("Not pinned", body: "Other text")

        let file = try #require(await write(vault, to: group, pinned: [id]))

        let pinned = try #require(file.pinned?[id])
        #expect(file.pinned?.count == 1)
        #expect(pinned.state == .readable && pinned.title == "\(secret) one" && pinned.folder == "Widget folder")
        let excerpt = try #require(pinned.excerpt)
        #expect(excerpt == journalPreview(text: body.trimmingCharacters(in: .whitespaces)))
        #expect(excerpt.hasSuffix("..."))
        #expect(excerpt.dropLast(3).utf16.count <= 100, "\(excerpt.utf16.count) units of the body left the vault")
        let shown = try #require(card(group, id))
        #expect(shown.status == .readable && shown.heading == "\(secret) one" && shown.detail == excerpt)
        #expect(shown.url.absoluteString.contains(id) && shown.url.absoluteString.contains("vault-note-test"))

        try vault.writer.rename(id: id, title: "\(secret) renamed")
        let edit = BlockEdit.insertParagraph(afterBlockId: nil, text: "Added later.", newBlockId: "b-new")
        _ = try vault.writer.editBlock(noteId: short, edit: edit)
        let edited = try #require(await write(vault, to: group, pinned: [id, short]))
        #expect(edited.pinned?[id]?.title == "\(secret) renamed")
        #expect(edited.pinned?[short]?.excerpt?.contains("Added later.") == true)
        #expect(edited.pinned?[short]?.excerpt?.contains("First line.") == true)
    }

    @Test("a body not on this device is notPulled, a deleted note missing, and the two draw differently")
    func notPulledAndMissing() async throws {
        let vault = try PinVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let group = try TemporaryGroup()
        let away = try vault.note("Away", body: "Written on the laptop.")
        let gone = try vault.note("Gone", body: "Soon deleted.")
        try vault.unpull(away)
        try vault.writer.delete(id: gone)
        let never = String(repeating: "ab", count: 16)

        let file = try #require(await write(vault, to: group, pinned: [away, gone, never]))

        #expect(file.pinned?[away]?.state == .notPulled && file.pinned?[away]?.title == "Away")
        #expect(file.pinned?[away]?.excerpt == nil)
        #expect(file.pinned?[gone]?.state == .missing && file.pinned?[gone]?.title == nil)
        #expect(file.pinned?[never]?.state == .missing)
        let awayCard = try #require(card(group, away))
        let goneCard = try #require(card(group, gone))
        #expect(awayCard.heading == "Away" && awayCard.detail == JournalCopy.notOnThisPhone)
        #expect(goneCard.message == "This note is no longer available")
        #expect(awayCard.message == nil && goneCard.detail == nil)
    }

    @Test("a file note is ok with no excerpt, even with no body on this device")
    func fileNote() async throws {
        let vault = try PinVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let group = try TemporaryGroup()
        let id = try vault.note("Scan", body: nil)
        try vault.sql("UPDATE notes SET attachment_id = 'att-scan', file_type = 'pdf' WHERE id = '\(id)';")
        try vault.unpull(id)
        #expect(try vault.vault.notes().file(id: id) != nil)

        let file = try #require(await write(vault, to: group, pinned: [id]))

        #expect(file.pinned?[id] == NotesSnapshot.Pinned(
            state: .readable, title: "Scan", emoji: nil, folder: nil, modifiedAt: file.pinned?[id]?.modifiedAt,
            excerpt: nil
        ))
    }

    @Test("the picker lists the bookmarked notes, then the 200 newest others; an unplaced note is not read")
    func picker() async throws {
        let vault = try PinVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let group = try TemporaryGroup()
        var ids: [String] = []
        for index in 1 ... 203 { ids.append(try vault.note("Note \(index)", body: nil)) }
        _ = try vault.writer.toggleBookmark(itemType: "note", itemId: ids[0])
        _ = try vault.writer.toggleBookmark(itemType: "note", itemId: ids[202])

        let file = try #require(await write(vault, to: group, pinned: []))

        let picker = try #require(file.picker)
        #expect(picker.favorites.map(\.id) == [ids[0], ids[202]])
        let page = BrowseSort.modifiedNewest.sorted(try vault.vault.notes().list()).prefix(200).map(\.id)
        #expect(picker.recent.map(\.id) == page.filter { $0 != ids[0] && $0 != ids[202] })
        #expect(file.pinned?.isEmpty == true)
        let sections = NoteChoiceOptions.sections(file)
        #expect(sections.map(\.title) == ["Bookmarks", "Recent"])
        #expect(sections[0].items.map(\.title) == ["Note 1", "Note 203"])
    }

    @Test("content off: no title, excerpt, folder or picker reaches the app group, and the card says Note")
    func contentOff() async throws {
        let vault = try PinVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let group = try TemporaryGroup()
        try vault.writer.createFolder(path: "\(secret) folder", icon: nil)
        let id = try vault.note("\(secret) title", body: "\(secret) body text", folder: "\(secret) folder")
        _ = try vault.writer.toggleBookmark(itemType: "note", itemId: id)
        _ = try #require(await write(vault, to: group, pinned: [id]))

        let file = try #require(await write(vault, to: group, pinned: [id], showContent: false))

        let bytes = try Data(contentsOf: group.root.appendingPathComponent("widgets/\(NotesSnapshot.fileName)"))
        let text = try #require(String(bytes: bytes, encoding: .utf8))
        for leak in [secret, "picker", "excerpt", "\"title\""] {
            #expect(!text.contains(leak), "notes.json holds \(leak)")
        }
        #expect(file.picker == nil && file.pinned?[id]?.state == .readable)
        #expect(NoteChoiceOptions.sections(file).isEmpty)
        let hidden = try #require(card(group, id))
        #expect(hidden.heading == "Note" && hidden.detail == nil && hidden.title == nil)
        #expect(card(group, nil)?.message == "Turn on Show Content in Widgets to choose a note")
    }

    @Test("a failed read of the placed widgets keeps this vault's pinned notes; body reads run last")
    func placementReadFailure() async throws {
        let vault = try PinVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let group = try TemporaryGroup()
        let id = try vault.note("Kept", body: "First.")
        _ = try #require(await write(vault, to: group, pinned: [id]))
        try vault.writer.delete(id: id)

        let file = try #require(await write(vault, to: group, pinned: nil))

        #expect(file.pinned?[id]?.state == .missing)
        var other = file
        other.vaultId = "another-vault"
        #expect(WidgetPlacements.Placed(other, vaultId: "vault-note-test") == WidgetPlacements.Placed())
        #expect(WidgetSnapshotWriter.exporters.last is NotesWidgetExporter)
        #expect(NotesWidgetExporter().kinds.contains(WidgetKind.note))
        #expect(WidgetMetaExporter().kinds.contains(WidgetKind.note))
    }
}
