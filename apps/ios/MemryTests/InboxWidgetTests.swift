import Foundation
import SwiftUI
import Testing
import WidgetKit

@testable import Memry

// #4930. `inbox.json` schema 1 as a shipped format, and the Inbox widget's
// timeline as a pure function of the snapshot and the date: one entry now,
// stale seven days after the write.

private let written = Date(timeIntervalSince1970: 1_800_000_000)

private let schemaOneSnapshot = InboxSnapshot(
    vaultId: "vault-1",
    writtenAt: written,
    count: 2,
    typeCounts: ["link": 1, "note": 1],
    rows: ["i1", "i2"],
    byType: ["link": ["i1"], "note": ["i2"]],
    items: [
        "i1": InboxSnapshot.Item(type: "link", title: "Read later", createdAt: written.addingTimeInterval(-3600)),
        "i2": InboxSnapshot.Item(type: "note", title: nil, createdAt: written.addingTimeInterval(-90000))
    ]
)

private func meta(
    vaultId: String = "vault-1", inbox: Bool = true, showContent: Bool = true
) -> SnapshotRead<WidgetMeta> {
    .found(sampleMeta(
        vaultId: vaultId,
        features: WidgetMeta.Features(inbox: inbox, journal: true, tasks: true, calendar: true),
        showContent: showContent
    ))
}

private func page(_ entry: InboxEntry) -> InboxPage? {
    if case let .content(page) = entry.state { page } else { nil }
}

@Suite("Inbox widget")
struct InboxWidgetTests {
    /// Widgets of an older or newer build read this file: its key names are
    /// the contract.
    @Test("inbox.json schema 1 keeps its key names, and a newer file with extra fields still reads")
    func schemaOne() throws {
        let group = try TemporaryGroup()
        let schemaOne = ##"{"byType":{"link":["i1"],"note":["i2"]},"count":2,"items":{"i1":{"createdAt":"##
            + ##""2027-01-15T07:00:00Z","title":"Read later","type":"link"},"i2":{"createdAt":"2027-01-14T07:00:00Z","##
            + ##""type":"note"}},"rows":["i1","i2"],"schema":1,"typeCounts":{"link":1,"note":1},"vaultId":"vault-1","##
            + ##""writtenAt":"2027-01-15T08:00:00Z"}"##

        try group.store.write(schemaOneSnapshot)

        let bytes = try Data(contentsOf: group.folder.appendingPathComponent(InboxSnapshot.fileName))
        #expect(String(bytes: bytes, encoding: .utf8) == schemaOne)
        let decoded: SnapshotRead<InboxSnapshot> = WidgetSnapshotStore.decode(Data(schemaOne.utf8))
        #expect(decoded.value == schemaOneSnapshot)

        let newer = schemaOne
            .replacingOccurrences(of: #""schema":1,"#, with: #""schema":1,"snoozed":3,"#)
            .replacingOccurrences(of: #""type":"link"}"#, with: #""type":"link","domain":"example.com"}"#)
        let read: SnapshotRead<InboxSnapshot> = WidgetSnapshotStore.decode(Data(newer.utf8))
        #expect(read.value == schemaOneSnapshot)
        let unknown: SnapshotRead<InboxSnapshot> = WidgetSnapshotStore.decode(
            Data(schemaOne.replacingOccurrences(of: #""schema":1"#, with: #""schema":2"#).utf8)
        )
        guard case .incompatible = unknown else {
            Issue.record("schema 2 read as \(unknown)")
            return
        }
    }

    @Test("one entry now, then stale seven days after the write; past that, one stale entry")
    func staleAfterSevenDays() {
        let now = written.addingTimeInterval(3600)
        let entries = InboxTimeline.timeline(.all, file: .found(schemaOneSnapshot), meta: meta(), now: now).entries
        #expect(entries.map(\.date) == [now, written.addingTimeInterval(7 * 86_400)])
        #expect(page(entries[0])?.waiting == 2)
        guard case .stale = entries[1].state else {
            Issue.record("the second entry is not stale")
            return
        }
        let late = InboxTimeline.timeline(
            .all, file: .found(schemaOneSnapshot), meta: meta(), now: written.addingTimeInterval(7 * 86_400 + 1)
        ).entries
        #expect(late.count == 1)
        guard case .stale = late[0].state else {
            Issue.record("a week-old file is not stale")
            return
        }
    }

    /// A quiet Inbox writes the same bytes every pass. The app writes at t0
    /// and again six days later with nothing changed; an hour past t0 + 7 days
    /// the widget still shows the page.
    @Test("an Inbox unchanged for a week is not stale while the app keeps writing it")
    func quietInboxStaysFresh() throws {
        let group = try TemporaryGroup()
        func snapshot(at date: Date) -> InboxSnapshot {
            var file = schemaOneSnapshot
            file.writtenAt = date
            return file
        }
        try group.store.write(snapshot(at: written))
        try group.store.write(snapshot(at: written.addingTimeInterval(6 * 86_400)))

        let entry = InboxTimeline.entry(
            .all, file: group.store.read(InboxSnapshot.self), meta: meta(),
            at: written.addingTimeInterval(7 * 86_400 + 3_600)
        )
        #expect(page(entry)?.waiting == 2, "the widget went stale: \(entry.state)")
    }

    @Test("no meta, another vault's file, an unknown schema or no file draw Open Memry; Inbox off draws module off")
    func states() {
        func state(_ file: SnapshotRead<InboxSnapshot>, _ meta: SnapshotRead<WidgetMeta>) -> WidgetState<InboxPage> {
            InboxTimeline.timeline(.all, file: file, meta: meta, now: written).entries[0].state
        }
        for (file, meta) in [
            (SnapshotRead.found(schemaOneSnapshot), SnapshotRead<WidgetMeta>.missing),
            (.found(schemaOneSnapshot), meta(vaultId: "vault-2")),
            (.incompatible, meta()),
            (.missing, meta()),
            (.unreadable, meta())
        ] {
            guard case .noSnapshot = state(file, meta) else {
                Issue.record("expected no snapshot for \(file) \(meta)")
                continue
            }
        }
        guard case .moduleOff(.inbox) = state(.found(schemaOneSnapshot), meta(inbox: false)) else {
            Issue.record("Inbox off does not draw module off")
            return
        }
        #expect(InboxTimeline.timeline(.all, file: .missing, meta: meta(), now: written).entries.count == 1)
    }

    @Test("a type draws that type's count and rows; a type with none is Inbox Zero")
    func typeFilter() {
        func shown(_ filter: InboxTypeFilter) -> InboxPage? {
            page(InboxTimeline.entry(filter, file: .found(schemaOneSnapshot), meta: meta(), at: written))
        }
        #expect(shown(.all)?.rows.map(\.id) == ["i1", "i2"])
        #expect(shown(.link)?.rows.map(\.id) == ["i1"])
        #expect(shown(.link)?.waiting == 1)
        #expect(shown(.voice)?.isEmpty == true)
        #expect(shown(.voice)?.rows.isEmpty == true)
    }

    @Test("the content switch reaches the page, and relevance is above zero while captures wait")
    func contentAndRelevance() {
        let hidden = InboxTimeline.entry(
            .all, file: .found(schemaOneSnapshot), meta: meta(showContent: false), at: written
        )
        #expect(page(hidden)?.showContent == false)
        #expect(hidden.relevance?.score ?? 0 > 0)
        let zero = InboxTimeline.entry(.voice, file: .found(schemaOneSnapshot), meta: meta(), at: written)
        #expect(zero.relevance?.score == 0)
    }

    @Test("an unset or unknown type parameter is every type; the stored names never change")
    func typeParameter() {
        var intent = InboxConfigurationIntent()
        #expect(intent.filter == .all)
        intent.type = "video"
        #expect(intent.filter == .all)
        intent.type = "link"
        #expect(intent.filter == .link)
        #expect(InboxTypeFilter.allCases.map(\.rawValue)
            == ["all", "link", "note", "image", "voice", "clip", "pdf", "social", "reminder"])
        #expect(InboxTypeFilter.all.title == "All types")
        #expect(InboxTypeFilter.link.title == "Links")
        #expect(WidgetKind.inbox == "memry.inbox")
    }

    @Test("VoiceOver reads a row's type and title, and only its type where a locked device redacts it")
    func accessibilityLabel() {
        let row = InboxPage.Row(
            id: "i1", item: InboxSnapshot.Item(type: "link", title: "Read later", createdAt: written)
        )
        #expect(InboxWidgetRow.accessibilityLabel(row, showContent: true, redactions: []) == "Link: Read later")
        #expect(InboxWidgetRow.accessibilityLabel(row, showContent: true, redactions: .privacy) == "Link")
        let locked = InboxWidgetRow.accessibilityLabel(row, showContent: true, redactions: [.privacy, .placeholder])
        #expect(locked == "Link")
        #expect(InboxWidgetRow.accessibilityLabel(row, showContent: false, redactions: []) == "Link")
    }
}
