import Foundation
import SwiftUI
import Testing
import WidgetKit

@testable import Memry

// #4928. `notes.json` schema 1 as a shipped format, the `source` parameter's
// ids and picker, and the Notes widget's timeline as a pure function of the
// snapshot and the date: one entry now, stale seven days after the write.

private let written = Date(timeIntervalSince1970: 1_800_000_000)
private let folderKey = NoteSource.folder(path: "Work").id
private let tagKey = NoteSource.tag(name: "ideas").id

private let schemaOneSnapshot = NotesSnapshot(
    vaultId: "vault-1",
    writtenAt: written,
    recent: NotesSnapshot.List(ids: ["n1", "n2"], count: 2),
    favorites: [
        NotesSnapshot.Favorite(kind: .note, id: "n2"),
        NotesSnapshot.Favorite(kind: .journal, id: "j1", date: "2027-01-15"),
        NotesSnapshot.Favorite(kind: .task, id: "t1", title: "Call")
    ],
    favoriteCount: 3,
    folders: [NotesSnapshot.Folder(path: "Work", name: "Work", icon: "💼")],
    tags: [NotesSnapshot.Tag(name: "ideas", color: "#ff0000")],
    lists: [folderKey: NotesSnapshot.List(ids: ["n1"], count: 1)],
    gone: [tagKey],
    notes: [
        "n1": NotesSnapshot.Note(title: "Plan", emoji: "🗓️", folder: "Work", modifiedAt: written - 60),
        "n2": NotesSnapshot.Note(title: "", emoji: nil, folder: nil, modifiedAt: nil)
    ]
)

private func meta(vaultId: String = "vault-1", showContent: Bool = true) -> SnapshotRead<WidgetMeta> {
    .found(sampleMeta(vaultId: vaultId, features: .allOn, showContent: showContent))
}

private func page(_ entry: NotesEntry) -> NotesPage? {
    if case let .content(page) = entry.state { page } else { nil }
}

/// What `source` draws with the content switch off.
private func hiddenPage(_ source: NoteSource) -> NotesPage? {
    page(NotesTimeline.entry(source, file: .found(schemaOneSnapshot), meta: meta(showContent: false), at: written))
}

private func page(_ source: NoteSource, _ file: NotesSnapshot = schemaOneSnapshot) -> NotesPage? {
    page(NotesTimeline.entry(source, file: .found(file), meta: meta(), at: written))
}

@Suite("Notes widget")
struct NotesWidgetTests {
    /// Widgets of an older or newer build read this file: its key names are
    /// the contract.
    @Test("notes.json schema 1 keeps its key names, and a newer file with extra fields still reads")
    func schemaOne() throws {
        let group = try TemporaryGroup()
        let schemaOne = ##"{"favoriteCount":3,"favorites":[{"id":"n2","kind":"note"},{"date":"2027-01-15","id":"j1","##
            + ##""kind":"journal"},{"id":"t1","kind":"task","title":"Call"}],"folders":[{"icon":"💼","name":"Work","##
            + ##""path":"Work"}],"gone":[""## + tagKey + ##""],"lists":{""## + folderKey
            + ##"":{"count":1,"ids":["n1"]}},"##
            + ##""notes":{"n1":{"emoji":"🗓️","folder":"Work","modifiedAt":"2027-01-15T07:59:00Z","title":"Plan"},"##
            + ##""n2":{"title":""}},"recent":{"count":2,"ids":["n1","n2"]},"schema":1,"##
            + ##""tags":[{"color":"#ff0000","name":"ideas"}],"vaultId":"vault-1","writtenAt":"2027-01-15T08:00:00Z"}"##

        try group.store.write(schemaOneSnapshot)

        let bytes = try Data(contentsOf: group.folder.appendingPathComponent(NotesSnapshot.fileName))
        #expect(String(bytes: bytes, encoding: .utf8) == schemaOne)
        let decoded: SnapshotRead<NotesSnapshot> = WidgetSnapshotStore.decode(Data(schemaOne.utf8))
        #expect(decoded.value == schemaOneSnapshot)

        let newer = schemaOne
            .replacingOccurrences(of: #""schema":1,"#, with: #""schema":1,"future":["n1"],"#)
            .replacingOccurrences(of: #""title":"Plan"}"#, with: #""title":"Plan","excerpt":"x"}"#)
        let read: SnapshotRead<NotesSnapshot> = WidgetSnapshotStore.decode(Data(newer.utf8))
        #expect(read.value == schemaOneSnapshot)
        let unknown: SnapshotRead<NotesSnapshot> = WidgetSnapshotStore.decode(
            Data(schemaOne.replacingOccurrences(of: #""schema":1"#, with: #""schema":2"#).utf8)
        )
        guard case .incompatible = unknown else {
            Issue.record("schema 2 read as \(unknown)")
            return
        }
    }

    @Test("source ids round-trip; unset, unknown or malformed is Recent; the forms never change")
    func sourceIds() {
        for source in [NoteSource.recent, .favorites, .folder(path: "A/B"), .tag(name: "x")] {
            #expect(NoteSource(source.id) == source)
        }
        #expect(NoteSource.favorites.id == "favorites")
        #expect(NoteSource.folder(path: "A/B").id == "folder:A/B")
        #expect(NoteSource.tag(name: "x").id == "tag:x")
        for stored in [nil, "", "folder:", "tag:", "bookmarks", "Recent"] as [String?] {
            #expect(NoteSource(stored) == .recent, "\(stored ?? "nil")")
        }
        #expect(WidgetKind.notes == "memry.notes")
    }

    @Test("content off: a folder or tag draws the content-hidden copy and no count; Recent keeps its count")
    func contentHidden() throws {
        for source in [NoteSource.folder(path: "Work"), .tag(name: "ideas"), .folder(path: "Home")] {
            let hidden = try #require(hiddenPage(source))
            #expect(hidden.availability == .contentHidden && hidden.isEmpty && hidden.rows.isEmpty)
            #expect(hidden.message == NotesWidgetCopy.contentHidden(source))
            #expect(hidden.summary == hidden.message)
        }
        #expect(hiddenPage(.recent)?.count == 2)
    }

    @Test("the age keeps room for the widest value it reaches before the file turns stale")
    func widestAge() {
        let now = written
        let minuteOld = now.addingTimeInterval(-60)
        let reserved = NotesWidgetRow.widestAge(NotesWidgetRow.age(since: minuteOld), since: minuteOld, now: now)
        let later = [600.0, 3000, 36_000, 7 * 86_400].map {
            NotesWidgetRow.age(since: minuteOld).format(now.addingTimeInterval($0))
        }
        for age in later {
            #expect(reserved.characters.count >= age.characters.count, "\(String(age.characters)) does not fit")
        }
    }

    @Test("the picker: Recent and Bookmarks, then Folders and Tags; the fixed two without a snapshot")
    func options() {
        let sections = NoteSourceOptions.sections(schemaOneSnapshot)
        #expect(sections.map(\.title) == [nil, "Folders", "Tags"])
        #expect(sections.flatMap(\.items).map(\.id) == ["recent", "favorites", "folder:Work", "tag:ideas"])
        #expect(sections.flatMap(\.items).map(\.title) == ["Recent", "Bookmarks", "Work", "#ideas"])
        #expect(NoteSourceOptions.sections(nil).flatMap(\.items).map(\.id) == ["recent", "favorites"])
    }

    @Test("each source draws its rows, names and messages")
    func pages() throws {
        let recent = try #require(page(.recent))
        #expect(recent.rows.map(NotesWidgetRow.title) == ["Plan", "Untitled"])
        #expect(recent.title == "Recent")
        let favorites = try #require(page(.favorites))
        #expect(favorites.rows.map(\.target) == [.note(id: "n2"), .journal(date: "2027-01-15"), .task(id: "t1")])
        #expect(favorites.rows.map(\.symbol) == ["doc", "calendar", "checkmark.square"])
        let folder = try #require(page(.folder(path: "Work")))
        #expect(folder.title == "Work" && folder.emoji == "💼" && folder.message == nil)
        #expect(page(.tag(name: "ideas"))?.message == "This tag is no longer available")
        #expect(page(.folder(path: "Home"))?.message == "Open Memry to load this folder")
        #expect(page(.tag(name: "new"))?.message == "Open Memry to load this tag")
        var empty = schemaOneSnapshot
        empty.recent = .empty
        empty.favorites = []
        empty.favoriteCount = 0
        #expect(page(.recent, empty)?.message == "No notes yet.")
        #expect(page(.favorites, empty)?.message == "No bookmarks yet.")
    }

    @Test("one entry now, then stale seven days after the write; past that, one stale entry")
    func staleAfterSevenDays() {
        let now = written.addingTimeInterval(3600)
        let entries = NotesTimeline.timeline(.recent, file: .found(schemaOneSnapshot), meta: meta(), now: now).entries
        #expect(entries.map(\.date) == [now, written.addingTimeInterval(7 * 86_400)])
        #expect(page(entries[0])?.count == 2)
        guard case .stale = entries[1].state else {
            Issue.record("the second entry is not stale")
            return
        }
        let late = NotesTimeline.timeline(
            .recent, file: .found(schemaOneSnapshot), meta: meta(), now: written.addingTimeInterval(7 * 86_400 + 1)
        ).entries
        #expect(late.count == 1)
        guard case .stale = late[0].state else {
            Issue.record("a week-old file is not stale")
            return
        }
    }

    @Test("no meta, another vault's file, an unknown schema or no file draw Open Memry")
    func openMemry() {
        let reads: [(SnapshotRead<NotesSnapshot>, SnapshotRead<WidgetMeta>)] = [
            (.found(schemaOneSnapshot), .missing),
            (.found(schemaOneSnapshot), meta(vaultId: "vault-2")),
            (.incompatible, meta()),
            (.missing, meta()),
            (.unreadable, meta())
        ]
        for (file, meta) in reads {
            let entry = NotesTimeline.entry(.recent, file: file, meta: meta, at: written)
            guard case .noSnapshot = entry.state else {
                Issue.record("\(file) with \(meta) drew \(entry.state)")
                continue
            }
        }
    }

    @Test("VoiceOver reads a title, and what the item is where a locked device redacts it")
    func accessibility() throws {
        let recent = try #require(page(.recent))
        #expect(NotesWidgetRow.accessibilityLabel(recent.rows[0], redactions: []) == "Plan")
        #expect(NotesWidgetRow.accessibilityLabel(recent.rows[0], redactions: .privacy) == "Note")
        let folder = try #require(page(.folder(path: "Work")))
        #expect(NotesWidgetTitle.accessibilityLabel(folder, redactions: []) == "Work")
        #expect(NotesWidgetTitle.accessibilityLabel(folder, redactions: .privacy) == "Folder")
        #expect(NotesWidgetTitle.accessibilityLabel(recent, redactions: .privacy) == "Recent")
    }
}
