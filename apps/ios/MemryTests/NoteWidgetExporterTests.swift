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

    init(vaultId: String = "vault-note-test") throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("widget-note-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        vault = try Vault.open(vaultId: vaultId, directory: directory.path)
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
    let (discovered, signal) = AsyncStream<Void>.makeStream()
    let writer = WidgetSnapshotWriter(
        vault: vault.vault,
        secureStore: vault.keychain,
        exporters: [WidgetMetaExporter(), NotesWidgetExporter()],
        files: group.store,
        executor: CoreExecutor(label: "note-widget-exporter-tests"),
        device: { WidgetDeviceSettings(features: .allOn, showContent: showContent) },
        reload: { _ in },
        now: { Date() },
        discover: {
            signal.yield(())
            return pinned.map { WidgetPlacements(notes: .init(notes: $0)) }
        }
    )
    await writer.write()
    var events = discovered.makeAsyncIterator()
    _ = await events.next()
    await writer.write()
    signal.finish()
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

    @Test("a pinned 300 KB log note is read in under a second, with the content switch on and off")
    func longLogNote() throws {
        let vault = try PinVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        // Each `[` with no `]` after it costs the core's preview a scan to the
        // end of the text: 10 s for the whole of this note (#6211).
        let line = "\u{1B}[32mINFO\u{1B}[0m GET /api/v1/items?page=2 200 12ms "
        let id = try vault.note("Server log", body: String(repeating: line, count: 300_000 / line.utf8.count))
        let reader = try vault.vault.notes()
        let byId = Dictionary(uniqueKeysWithValues: try reader.list().map { ($0.id, $0) })

        for showContent in [true, false] {
            // The read alone, off the writer's queues, so a loaded test host
            // does not add its waits.
            var pinned: [String: NotesSnapshot.Pinned] = [:]
            let elapsed = ContinuousClock().measure {
                pinned = NotesWidgetExporter.pinned(
                    [id], known: [], reader: reader, byId: byId, folderNames: [:], showContent: showContent
                )
            }

            #expect(elapsed < .seconds(1), "content \(showContent ? "on" : "off"): \(elapsed)")
            #expect(pinned[id]?.state == .readable)
            let excerpt = pinned[id]?.excerpt
            #expect(showContent ? excerpt?.hasPrefix("\u{1B}[32mINFO") == true : excerpt == nil)
        }
    }

    @Test("for notes of prose, links and CJK text the excerpt is the core's preview of the whole body")
    func excerptMatchesWholeBodyPreview() {
        let prose = "# Weekly review\n**Shipped** the [sync fix](https://memrynote.com/changelog) and "
            + "talked to [[Ayşe Yılmaz|Ayşe]] about _widgets_. ![chart](chart.png) Next week: release notes. "
        let texts = [
            String(repeating: prose, count: 60),
            String(repeating: "今日は湖まで歩いて戻ってきた。", count: 400),
            String(repeating: "Straße café naïve résumé \u{1F44D}\u{1F3FD} ", count: 300),
            "First line.\nSecond line...",
            "Short"
        ]
        for text in texts {
            #expect(NotesWidgetExporter.excerpt(of: text) == journalPreview(text: text), "\(text.prefix(20))")
        }
    }

    @Test("an excerpt cut inside an emoji ends on the last whole character before the ellipsis")
    func excerptEndsOnWholeCharacter() async throws {
        let vault = try PinVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let group = try TemporaryGroup()
        let family = "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}"
        let bodies = [
            String(repeating: "a", count: 99) + "\u{1F600}": String(repeating: "a", count: 99),
            String(repeating: "c", count: 98) + family: String(repeating: "c", count: 98),
            String(repeating: "d", count: 97) + family: String(repeating: "d", count: 97),
            String(repeating: "e", count: 96) + family: String(repeating: "e", count: 96)
        ]
        var ids: [String: String] = [:]
        for body in bodies.keys { ids[body] = try vault.note("Emoji", body: body + " tail") }

        let file = try #require(await write(vault, to: group, pinned: Set(ids.values)))

        for (body, kept) in bodies {
            let excerpt = try #require(file.pinned?[ids[body] ?? ""]?.excerpt)
            #expect(excerpt == kept + "...", "\(excerpt.unicodeScalars.suffix(6).map { String($0.value, radix: 16) })")
        }
    }

    @Test("a body not on this device is notPulled, a deleted note missing, and the two draw differently")
    func notPulledAndMissing() async throws {
        let vault = try PinVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let group = try TemporaryGroup()
        let away = try vault.note("Away", body: "Written on the laptop.")
        let gone = try vault.note("Gone", body: "Soon deleted.")
        try vault.unpull(away)
        let before = try #require(await write(vault, to: group, pinned: [away, gone]))
        try #require(before.pinned?[gone]?.state == .readable)
        try vault.writer.delete(id: gone)

        let file = try #require(await write(vault, to: group, pinned: [away, gone]))

        #expect(file.pinned?[away]?.state == .notPulled && file.pinned?[away]?.title == "Away")
        #expect(file.pinned?[away]?.excerpt == nil)
        #expect(file.pinned?[gone]?.state == .missing && file.pinned?[gone]?.title == nil)
        #expect(file.removalsVerified == true)
        let awayCard = try #require(card(group, away))
        let goneCard = try #require(card(group, gone))
        #expect(awayCard.heading == "Away" && awayCard.detail == JournalCopy.notOnThisPhone)
        #expect(goneCard.message == "This note is no longer available")
        #expect(awayCard.message == nil && goneCard.detail == nil)
    }

    @Test("a pin seen only in the previous vault stays out of the snapshot, even after discovery fails")
    func foreignPinIsNotMissing() async throws {
        let previous = try PinVault(vaultId: "previous-note-vault")
        defer { try? FileManager.default.removeItem(at: previous.directory) }
        let vault = try PinVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let group = try TemporaryGroup()
        let foreign = try previous.note("Previous private note", body: "Previous private body")
        let local = try vault.note("Local", body: "Here")
        let old = try #require(await write(previous, to: group, pinned: [foreign]))
        try #require(old.pinned?[foreign]?.state == .readable)
        #expect(WidgetPlacements.Placed(old, vaultId: vault.vault.id()) == WidgetPlacements.Placed())

        for placements: Set<String>? in [[local, foreign], nil] {
            let file = try #require(await write(vault, to: group, pinned: placements))
            #expect(file.vaultId == vault.vault.id())
            #expect(file.pinned?[local]?.state == .readable)
            #expect(file.pinned?[foreign] == nil)
            #expect(card(group, foreign)?.status == .notLoaded)
            let bytes = try group.allBytes()
            for value in [foreign, "Previous private note", "Previous private body"] {
                #expect(bytes.range(of: Data(value.utf8)) == nil)
            }
        }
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
        let sections = NoteChoiceOptions.sections(file, matching: nil)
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
        #expect(NoteChoiceOptions.sections(file, matching: nil).isEmpty)
        #expect(NoteChoiceOptions.sections(file, matching: secret).isEmpty)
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
        let before = try #require(await write(vault, to: group, pinned: [id]))
        try #require(before.pinned?[id]?.state == .readable)
        try vault.writer.delete(id: id)

        let file = try #require(await write(vault, to: group, pinned: nil))

        #expect(file.pinned?[id]?.state == .missing)
        #expect(file.removalsVerified == true)
        let reopened = try #require(await write(vault, to: group, pinned: nil))
        #expect(reopened.pinned?[id]?.state == .missing)
        #expect(WidgetSnapshotWriter.exporters.last is NotesWidgetExporter)
        #expect(NotesWidgetExporter().kinds.contains(WidgetKind.note))
        #expect(WidgetMetaExporter().kinds.contains(WidgetKind.note))
    }
}
