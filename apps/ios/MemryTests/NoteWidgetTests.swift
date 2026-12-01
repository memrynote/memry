import Foundation
import SwiftUI
import Testing
import WidgetKit

@testable import Memry

// #4929. `notes.json`'s picker and pinned entries as a shipped format, the
// `note` parameter's options, and the Note widget's timeline as a pure
// function of the snapshot, the chosen id and the date.

private let written = Date(timeIntervalSince1970: 1_800_000_000)

private let pinnedSnapshot = NotesSnapshot(
    vaultId: "vault-1", writtenAt: written, recent: .empty, favorites: [], favoriteCount: 0, folders: [], tags: [],
    lists: [:], gone: [], notes: [:],
    picker: NotesSnapshot.Picker(
        favorites: [NotesSnapshot.Choice(id: "n1", title: "Plan", emoji: "🗓️")],
        recent: [NotesSnapshot.Choice(id: "n2", title: "", emoji: nil)]
    ),
    pinned: [
        "n1": NotesSnapshot.Pinned(
            state: .readable, title: "Plan", emoji: "🗓️", folder: "Work", modifiedAt: written - 60,
            excerpt: "First line."
        ),
        "n2": NotesSnapshot.Pinned(state: .notPulled, title: "", modifiedAt: written - 120),
        "n3": NotesSnapshot.Pinned(state: .missing)
    ]
)

private func meta(vaultId: String = "vault-1", showContent: Bool = true) -> SnapshotRead<WidgetMeta> {
    .found(sampleMeta(vaultId: vaultId, features: .allOn, showContent: showContent))
}

private func card(_ id: String?, showContent: Bool = true) -> NoteCard? {
    let entry = NoteTimeline.entry(id, file: .found(pinnedSnapshot), meta: meta(showContent: showContent), at: written)
    if case let .content(card) = entry.state { return card }
    return nil
}

@Suite("Note widget")
struct NoteWidgetTests {
    @Test("notes.json keeps the picker's and pinned entries' key names; an older file reads with neither")
    func schema() throws {
        let group = try TemporaryGroup()
        let golden = ##"{"favoriteCount":0,"favorites":[],"folders":[],"gone":[],"lists":{},"notes":{},"##
            + ##""picker":{"favorites":[{"emoji":"🗓️","id":"n1","title":"Plan"}],"recent":[{"id":"n2","title":""}]},"##
            + ##""pinned":{"n1":{"emoji":"🗓️","excerpt":"First line.","folder":"Work","##
            + ##""modifiedAt":"2027-01-15T07:59:00Z","state":"ok","title":"Plan"},"##
            + ##""n2":{"modifiedAt":"2027-01-15T07:58:00Z","state":"notPulled","title":""},"n3":{"state":"missing"}},"##
            + ##""recent":{"count":0,"ids":[]},"schema":1,"tags":[],"vaultId":"vault-1","##
            + ##""writtenAt":"2027-01-15T08:00:00Z"}"##

        try group.store.write(pinnedSnapshot)

        let bytes = try Data(contentsOf: group.folder.appendingPathComponent(NotesSnapshot.fileName))
        #expect(String(bytes: bytes, encoding: .utf8) == golden)
        let decoded: SnapshotRead<NotesSnapshot> = WidgetSnapshotStore.decode(Data(golden.utf8))
        #expect(decoded.value == pinnedSnapshot)
        let older = golden.replacing(/"picker":.*"recent":\{"count"/, with: #""recent":{"count""#)
        let read: SnapshotRead<NotesSnapshot> = WidgetSnapshotStore.decode(Data(older.utf8))
        #expect(read.value?.picker == nil && read.value?.pinned == nil && read.value?.vaultId == "vault-1")
    }

    @Test("the kind and the parameters' names never change; an empty id is no choice; find never moves the tile")
    func names() {
        #expect(WidgetKind.note == "memry.note")
        var intent = NoteConfigurationIntent()
        #expect(intent.find == nil && intent.noteId == nil)
        intent.find = "plan"
        #expect(intent.noteId == nil)
        intent.note = ""
        #expect(intent.noteId == nil)
        intent.note = "n1"
        #expect(intent.noteId == "n1")
        #expect(String(describing: NoteConfigurationIntent.self) == "NoteConfigurationIntent")
        #expect(Mirror(reflecting: intent).children.map(\.label) == ["_find", "_note"])
    }

    @Test("the options: Bookmarks, then Recent, each emoji and title; none with no picker")
    func options() {
        let sections = NoteChoiceOptions.sections(pinnedSnapshot, matching: nil)
        #expect(sections.map(\.title) == ["Bookmarks", "Recent"])
        #expect(sections.flatMap(\.items).map(\.id) == ["n1", "n2"])
        #expect(sections.flatMap(\.items).map(\.title) == ["🗓️ Plan", "Untitled"])
        var hidden = pinnedSnapshot
        hidden.picker = nil
        #expect(NoteChoiceOptions.sections(hidden, matching: nil).isEmpty)
        #expect(NoteChoiceOptions.sections(nil, matching: nil).isEmpty)
    }

    @Test("find keeps the titles that contain it, ignoring case and diacritics, in order; blank finds everything")
    func find() {
        var file = pinnedSnapshot
        file.picker = NotesSnapshot.Picker(
            favorites: [NotesSnapshot.Choice(id: "n1", title: "Plan", emoji: "🗓️")],
            recent: [
                NotesSnapshot.Choice(id: "n4", title: "Café plans", emoji: nil),
                NotesSnapshot.Choice(id: "n5", title: "Recipes", emoji: nil),
                NotesSnapshot.Choice(id: "n2", title: "", emoji: nil)
            ]
        )
        let ids = { (find: String?) in NoteChoiceOptions.sections(file, matching: find).map { $0.items.map(\.id) } }
        #expect(ids("PLAN") == [["n1"], ["n4"]])
        #expect(ids("cafe") == [["n4"]])
        #expect(NoteChoiceOptions.sections(file, matching: "cafe").map(\.title) == ["Recent"])
        #expect(ids(" recipe ") == [["n5"]])
        #expect(ids("untitled") == [["n2"]])
        #expect(ids("zzz").isEmpty)
        for everything in [nil, "", "  "] {
            #expect(ids(everything) == [["n1"], ["n4", "n5", "n2"]])
        }
        file.picker = nil
        #expect(NoteChoiceOptions.sections(file, matching: "plan").isEmpty)
    }

    @Test("find matches Turkish dotted and dotless i in either case", arguments: [
        ("Işık notları", "ışık"),
        ("IŞIK", "ışık"),
        ("ılık su", "ILIK"),
        ("İstanbul", "istanbul")
    ])
    func findTurkish(title: String, find: String) {
        var file = pinnedSnapshot
        file.picker = NotesSnapshot.Picker(
            favorites: [],
            recent: [NotesSnapshot.Choice(id: "n1", title: title, emoji: nil)]
        )
        #expect(NoteChoiceOptions.sections(file, matching: find).map { $0.items.map(\.id) } == [["n1"]])
    }

    @Test("each state draws its own card: unchosen, not loaded, ok, notPulled and missing")
    func states() throws {
        #expect(card(nil)?.message == "Choose a note")
        #expect(card("n9")?.message == "Open Memry to load this note")
        let shown = try #require(card("n1"))
        #expect(shown.message == nil && shown.heading == "Plan" && shown.detail == "First line.")
        #expect(shown.folder == "Work")
        let away = try #require(card("n2"))
        #expect(away.message == nil && away.heading == "Untitled" && away.detail == JournalCopy.notOnThisPhone)
        let gone = try #require(card("n3"))
        #expect(gone.message == "This note is no longer available" && gone.detail == nil)
        #expect(shown.url == AppLink(destination: .note(id: "n1"), vaultId: "vault-1").url)
        #expect(away.url == AppLink(destination: .note(id: "n2"), vaultId: "vault-1").url)
        #expect(gone.url == AppLink(destination: .notes, vaultId: "vault-1").url)
        #expect(card(nil)?.url == AppLink(destination: .notes, vaultId: "vault-1").url)
    }

    @Test("content off: the icon and Note, no title, emoji, folder or excerpt, even from an older file")
    func contentHidden() throws {
        let hidden = try #require(card("n1", showContent: false))
        #expect(hidden.heading == "Note" && hidden.detail == nil)
        #expect(hidden.title == nil && hidden.emoji == nil && hidden.folder == nil && hidden.excerpt == nil)
        #expect(card(nil, showContent: false)?.message == "Turn on Show Content in Widgets to choose a note")
    }

    @Test("VoiceOver reads the title, and Note where a locked device redacts it")
    func accessibility() throws {
        let shown = try #require(card("n1"))
        #expect(NoteCardView.headingLabel(shown, redactions: []) == "Plan")
        #expect(NoteCardView.headingLabel(shown, redactions: .privacy) == "Note")
    }

    @Test("one entry now, then stale seven days after the write; no meta or another vault draws Open Memry")
    func timeline() {
        let now = written.addingTimeInterval(3600)
        let entries = NoteTimeline.timeline("n1", file: .found(pinnedSnapshot), meta: meta(), now: now).entries
        #expect(entries.map(\.date) == [now, written.addingTimeInterval(7 * 86_400)])
        guard case .stale = entries[1].state else {
            Issue.record("the second entry is not stale")
            return
        }
        for (file, meta) in [
            (SnapshotRead<NotesSnapshot>.found(pinnedSnapshot), SnapshotRead<WidgetMeta>.missing),
            (.found(pinnedSnapshot), meta(vaultId: "vault-2")), (.incompatible, meta()), (.missing, meta())
        ] {
            guard case .noSnapshot = NoteTimeline.entry("n1", file: file, meta: meta, at: written).state else {
                Issue.record("\(file) with \(meta) did not draw Open Memry")
                continue
            }
        }
    }
}
