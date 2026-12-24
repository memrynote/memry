import Foundation
import MemryCore
import SwiftUI
import Testing

@testable import Memry

// What the kitchen-sink note (`notes/iOS Parity Test.md`) showed was drawn
// wrong on device, held here as values so it cannot come back quietly.

private func run(
    _ text: String,
    marks: [String] = [],
    markAttrs: [String: String] = [:],
    target: String? = nil
) -> InlineRun {
    InlineRun(text: text, marks: marks, markAttrs: markAttrs, target: target)
}

private func block(
    _ kind: String,
    id: String? = nil,
    depth: UInt32 = 0,
    props: [String: String] = [:],
    text: String = ""
) -> Block {
    Block(
        id: id,
        kind: kind,
        depth: depth,
        props: props.sorted { $0.key < $1.key }.map { BlockProp(name: $0.key, value: $0.value) },
        inline: text.isEmpty ? [] : [run(text)]
    )
}

@Suite("Inline nodes carry no text and still read")
struct NoteInlineLabelTests {
    // Each of these is an atom in BlockNote's schema: the core hands it over
    // as an EMPTY run, and drawing the run's text drew "Wiki link: ." on
    // device.

    @Test("a wiki link reads as its alias, and as its title when it has none")
    func wikiLinks() {
        let aliased = run(
            "", marks: ["wikiLink"],
            markAttrs: ["wikiLink.target": "Deep Work", "wikiLink.alias": "Cal Newport book"],
            target: "Deep Work"
        )
        let bare = run(
            "", marks: ["wikiLink"],
            markAttrs: ["wikiLink.target": "Dune", "wikiLink.alias": ""],
            target: "Dune"
        )
        #expect(NoteInlineLabel.text(of: aliased) == "Cal Newport book")
        #expect(NoteInlineLabel.text(of: bare) == "Dune")
    }

    @Test("a link mention reads as the best name it stores, never blank")
    func linkMentions() {
        let domainOnly = run(
            "", marks: ["linkMention"],
            markAttrs: [
                "linkMention.url": "https://github.com/memrynote/memry",
                "linkMention.domain": "github.com",
                "linkMention.title": "",
                "linkMention.siteName": "",
            ]
        )
        #expect(NoteInlineLabel.text(of: domainOnly) == "github.com")
    }

    @Test("a detailed preview keeps a link label without a destination")
    @MainActor
    func linkMentionPreviewWithoutDestination() {
        for (title, label) in [("Launch notes", "Launch notes"), ("", "xn--pple-43d.com")] {
            let mention = run(
                "", marks: ["linkMention"],
                markAttrs: ["linkMention.title": title, "linkMention.domain": "\u{430}pple.com"]
            )
            let preview = NoteRowDetail(NoteListDetail(noteId: "note", preview: [mention], tags: [])).preview
            #expect(String(preview.characters) == label)
            #expect(preview.runs.allSatisfy { $0.link == nil })
        }
    }

    /// Same cases as `linkMentionDisplayHost` in
    /// `packages/editor-schema/src/inline/link-mention.test.ts` (#4751).
    /// Pinned cases agree; invalid-IDNA output is engine-dependent but always
    /// ASCII with controls stripped.
    @Test(
        "a link mention's host reads as display-safe ASCII",
        arguments: [
            ("\u{430}pple.com", "xn--pple-43d.com"),
            ("evil\u{202E}com.example", "evilcom.example"),
            ("a\u{200B}b\u{2066}c\u{85}.example", "abc.example"),
            ("github.com", "github.com"),
            ("xn--pple-43d.com", "xn--pple-43d.com"),
            ("x.com/\u{15F}", "x.com/%C5%9F"),
        ]
    )
    func linkMentionHostIsDisplaySafe(domain: String, label: String) {
        let mention = run(
            "", marks: ["linkMention"],
            markAttrs: [
                "linkMention.url": "https://example.test/",
                "linkMention.domain": domain,
                "linkMention.title": "",
                "linkMention.siteName": "",
            ]
        )
        #expect(NoteInlineLabel.text(of: mention) == label)
    }

    @Test("a full-format date reads as desktop's absolute date")
    func fullDate() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/Istanbul") ?? .gmt
        calendar.locale = Locale(identifier: "en_GB")
        calendar.firstWeekday = 2
        let mention = run(
            "", marks: ["dateMention"],
            markAttrs: [
                "dateMention.dateISO": "2026-11-01T00:00:00.000Z",
                "dateMention.dateFormat": "full",
                "dateMention.hasTime": "false",
            ]
        )
        let label = NoteInlineLabel.dateMention(mention, now: .now, calendar: calendar)
        #expect(label.hasPrefix("1 "))
        #expect(label.hasSuffix(", 2026"))
    }

    @Test("a relative date one day out reads as Tomorrow")
    func relativeDate() throws {
        let calendar = NoteInlineLabel.desktopCalendar
        let now = try #require(calendar.date(from: DateComponents(year: 2026, month: 9, day: 23, hour: 10)))
        let tomorrow = try #require(calendar.date(byAdding: .day, value: 1, to: now))
        let mention = run(
            "", marks: ["dateMention"],
            markAttrs: [
                "dateMention.dateISO": tomorrow.formatted(.iso8601),
                "dateMention.dateFormat": "relative",
                "dateMention.hasTime": "false",
            ]
        )
        #expect(NoteInlineLabel.dateMention(mention, now: now, calendar: calendar) == "Tomorrow")
    }

    @Test("a run with text of its own keeps it")
    func ownTextWins() {
        #expect(NoteInlineLabel.text(of: run("#reading", marks: ["hashTag"])) == "#reading")
    }

    @Test("a plain run sets no font and no ink, so the block's own show through")
    func plainRunsInherit() {
        // Setting the body font on every run made every heading body-sized;
        // setting the primary ink hid a block's `textColor`.
        let piece = NoteInline.attributed(run("Heading level 2"))
        #expect(piece.font == nil)
        #expect(piece.foregroundColor == nil)
    }
}

@Suite("Block list folding")
struct NoteBlockListFoldTests {
    private let blocks = [
        block("toggleListItem", id: "closed", props: ["open": "false"], text: "Closed"),
        block("paragraph", depth: 1, text: "Hidden"),
        block("toggleListItem", id: "open", props: ["open": "true"], text: "Open"),
        block("paragraph", depth: 1, text: "Shown"),
        block("paragraph", text: "After"),
    ]

    private func texts(_ rows: [NoteBlockList.Row]) -> [String] {
        rows.map { $0.block.inline.map(\.text).joined() }
    }

    @Test("a closed toggle hides its body and an open one shows it")
    func closedHides() {
        #expect(texts(NoteBlockList.rows(of: blocks)) == ["Closed", "Open", "Shown", "After"])
    }

    @Test("flipping a toggle on screen overrides the document's state")
    func flippingOverrides() {
        let rows = NoteBlockList.rows(of: blocks, flipped: ["closed", "open"])
        #expect(texts(rows) == ["Closed", "Hidden", "Open", "After"])
    }

    @Test("a block indented under a closed toggle opens it, as desktop does (#2670)")
    func indentingUnderAClosedToggleOpensIt() {
        let before = [
            block("toggleListItem", id: "t", text: "Toggle"),
            block("paragraph", id: "p", text: "Child"),
        ]
        let after = [
            block("toggleListItem", id: "t", text: "Toggle"),
            block("paragraph", id: "p", depth: 1, text: "Child"),
        ]
        let flipped = NoteBlockList.flipped([], from: before, to: after)
        #expect(texts(NoteBlockList.rows(of: after, flipped: flipped)) == ["Toggle", "Child"])
    }

    @Test("an open toggle stays open when it gains a child")
    func anOpenToggleThatGainsStaysOpen() {
        var grown = blocks
        grown.insert(block("paragraph", depth: 1, text: "New"), at: 4)
        #expect(NoteBlockList.flipped(["closed"], from: blocks, to: grown) == ["closed"])
    }

    @Test("an open toggle closes when its last child leaves, as desktop does (#2819)")
    func losingTheLastChildCloses() {
        let emptied = blocks.filter { $0.inline.first?.text != "Shown" }
        let flipped = NoteBlockList.flipped([], from: blocks, to: emptied)
        #expect(flipped == ["open"])
        #expect(NoteBlockList.rows(of: emptied, flipped: flipped).first { $0.block.id == "open" }?.isOpen == false)
    }

    @Test("an open toggle that keeps a child stays open")
    func losingOneOfTwoChildrenKeepsItOpen() {
        var two = blocks
        two.insert(block("paragraph", depth: 1, text: "Second"), at: 4)
        #expect(NoteBlockList.flipped([], from: two, to: blocks).isEmpty)
    }

    @Test("a toggle's children sit 4pt past its summary text, as desktop's do (#2819)")
    func childrenIndentPastTheSummary() {
        let nested = [
            block("toggleListItem", id: "outer", props: ["open": "true"], text: "Outer"),
            block("toggleListItem", id: "inner", depth: 1, props: ["open": "true"], text: "Inner"),
            block("paragraph", depth: 2, text: "Deep"),
            block("paragraph", depth: 1, text: "Child"),
            block("paragraph", text: "After"),
        ]
        #expect(NoteBlockList.rows(of: nested).map(\.toggleDepth) == [0, 1, 2, 1, 0])
        // The summary starts after the chevron column and its gap.
        let summary = Tokens.Space.inset + Tokens.Space.small
        let child = Tokens.Space.inset + ToggleSummaryRow.childShift
        #expect(child - summary == 4)
    }

    @Test("an opened toggle keeps its state when a block above it comes or goes")
    func stateFollowsTheToggle() {
        let shifted = [block("paragraph", text: "Above")] + blocks
        #expect(texts(NoteBlockList.rows(of: shifted, flipped: ["closed"])).contains("Hidden"))
    }
}

@Suite("Property definitions and relations")
struct NotePropertyShapeTests {
    @Test("a status reads its options out of its categories, in desktop's order")
    func statusCategories() {
        let json = """
            {"categories":{"done":{"label":"Complete","options":[{"value":"done"}]},\
            "todo":{"label":"To-do","options":[{"value":"idea"},{"value":"backlog"}]},\
            "in_progress":{"label":"In progress","options":[{"value":"active"}]}}}
            """
        #expect(NotePropertyOptions.values(of: json) == ["idea", "backlog", "active", "done"])
    }

    @Test("a select still reads its flat list")
    func selectList() {
        let json = #"[{"value":"high"},{"value":"low"}]"#
        #expect(NotePropertyOptions.values(of: json) == ["high", "low"])
    }

    @Test("a list of memry URIs is a relation whatever the stored type says")
    func relationByValue() {
        let related = NoteProperty(
            name: "related",
            valueJson: #"["memry://note/6jnobxl7wd63","memry://note/c4rq76xjws56"]"#,
            typeName: "text",
            optionsJson: nil,
            color: nil
        )
        let plain = NoteProperty(
            name: "format", valueJson: #"["Kindle"]"#, typeName: "multiselect",
            optionsJson: nil, color: nil
        )
        #expect(NotePropertyKind.of(related) == .relation)
        #expect(NotePropertyKind.of(plain) == .multiselect)
    }
}
