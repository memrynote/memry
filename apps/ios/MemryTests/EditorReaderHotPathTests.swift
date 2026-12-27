//
//  EditorReaderHotPathTests.swift
//  Correctness and edge-case coverage for the large-note editor and reader
//  hot-path optimizations: ReviewMarkStyle, ISO8601FastParser, @ mention
//  indexing, BlockText.tagPill caching, InlineTagTracker, MarkdownShortcuts,
//  and NoteFind.
//

import Foundation
import MemryCore
import SwiftUI
import Testing
import UIKit

@testable import Memry

// MARK: - 1. ReviewMarkStyle UTF-8 / Unicode Equivalence & Caching

@Suite("ReviewMarkStyle fast Unicode search & caching")
struct ReviewMarkFastSearchTests {
    private func mark(_ visibleText: String, id: String? = nil) -> ReviewComment {
        ReviewComment(
            id: id ?? visibleText,
            kind: .comment,
            visibleText: visibleText,
            start: 0,
            end: UInt32(visibleText.utf16.count),
            originalText: nil,
            body: nil,
            metadata: nil,
            createdAt: nil
        )
    }

    private func referenceUnambiguous(_ marks: [ReviewComment], in text: String) -> [ReviewComment] {
        marks.filter { mark in
            let needle = mark.visibleText
            guard !needle.isEmpty, let first = text.range(of: needle) else { return false }
            return text.range(of: needle, range: first.upperBound ..< text.endIndex) == nil
        }
    }

    @Test("matches String.range(of:) across emoji, combining marks, CJK, Turkish, CRLF, and duplicates")
    func unicodeAndBoundaryParity() {
        let text = [
            "hello cafe\u{0301} world",
            "second caf\u{00E9} occurrence",
            "unique na\u{00EF}ve word",
            "family 👨‍👩‍👧‍👦 and flag 🇹🇷 and keycap 1️⃣",
            "Turkish İstanbul and ısparta and I\u{0307}zmir",
            "CJK 你好世界 and こんにちは",
            "dup anchor and dup anchor",
            "triple aaa and quad aaaa",
            "crlf line\r\nnext",
        ].joined(separator: "\n")

        let needles = [
            "",
            "hello",
            "missing",
            "e",
            "cafe",
            "cafe\u{0301}",
            "caf\u{00E9}",
            "nai\u{0308}ve",
            "na\u{00EF}ve",
            "👨",
            "👨‍👩‍👧‍👦",
            "🇹",
            "🇹🇷",
            "1",
            "1️⃣",
            "İstanbul",
            "I\u{0307}stanbul",
            "İzmir",
            "I\u{0307}zmir",
            "ısparta",
            "你好世界",
            "dup anchor",
            "aa",
            "line\r",
            "\nnext",
            "line\r\nnext",
        ]
        let marks = needles.enumerated().map { mark($1, id: "m\($0)") }

        let expected = referenceUnambiguous(marks, in: text).map(\.id)
        let actual = ReviewMarkStyle.unambiguous(marks, in: text).map(\.id)
        #expect(actual == expected)
    }

    @Test("resolveAndFilter matches resolved + unambiguous on mixed markdown and Unicode marks")
    func resolveAndFilterParity() {
        let text = "start bold text, cafe\u{0301} unique, İstanbul unique, dup and dup"
        let raw = [
            mark("start **bold", id: "md"),
            mark("caf\u{00E9} unique", id: "nfc-on-nfd"),
            mark("I\u{0307}stanbul unique", id: "nfd-on-nfc"),
            mark("**dup**", id: "dup"),
            mark("not here", id: "absent"),
        ]

        let combined = ReviewMarkStyle.resolveAndFilter(raw, in: text)
        let resolved = ReviewMarkStyle.resolved(raw, in: text)
        let unambiguous = ReviewMarkStyle.unambiguous(resolved, in: text)
        #expect(combined.shown == resolved)
        #expect(combined.unambiguous == unambiguous)
        #expect(combined.unambiguous.map(\.id) == ["md", "nfc-on-nfd", "nfd-on-nfc"])
    }

    @MainActor
    @Test("NoteReadViewModel caches shownComments and unambiguousReviewMarks across reloads")
    func viewModelCachesAndRefreshesReviewMarks() async {
        final class ReloadableReader: NotesReading, @unchecked Sendable {
            var text: String
            var markList: [ReviewComment]

            init(text: String, markList: [ReviewComment]) {
                self.text = text
                self.markList = markList
            }

            func folders() async throws -> [FolderSummary] { [] }
            func list() async throws -> [NoteSummary] { [] }
            func read(id: String) async throws -> NoteDetail? {
                NoteDetail(
                    summary: NoteSummary(
                        id: id, title: "Test", folderPath: nil, emoji: nil,
                        createdAt: nil, modifiedAt: nil, aliases: []
                    ),
                    body: NoteBody(text: text, present: true)
                )
            }
            func comments(id: String) async throws -> [ReviewComment] { markList }
        }

        let reader = ReloadableReader(
            text: "unique phrase here",
            markList: [mark("unique **phrase", id: "c1")]
        )
        let model = NoteReadViewModel(route: NoteRoute(id: "n1"), reader: reader)
        await model.loadIfNeeded()

        #expect(model.shownComments.map(\.visibleText) == ["unique phrase"])
        #expect(model.unambiguousReviewMarks.map(\.id) == ["c1"])

        // When the anchor duplicates on reload, the cached unambiguous list drops it.
        reader.text = "unique phrase and unique phrase"
        await model.reload()
        #expect(model.shownComments.map(\.visibleText) == ["unique phrase"])
        #expect(model.unambiguousReviewMarks.isEmpty)
    }
}

// MARK: - 2. ISO8601FastParser Exact Equivalence

@Suite("ISO8601FastParser exact Date equivalence")
struct ISO8601FastParserTests {
    private nonisolated(unsafe) static let refFractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        f.timeZone = TimeZone(secondsFromGMT: 0)
        return f
    }()

    private nonisolated(unsafe) static let refPlain: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        f.timeZone = TimeZone(secondsFromGMT: 0)
        return f
    }()

    private nonisolated(unsafe) static let refDay: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withFullDate]
        f.timeZone = TimeZone(secondsFromGMT: 0)
        return f
    }()

    @Test("matches ISO8601DateFormatter across fractional digits 1..9, offsets, and leap days", arguments: [
        "2026-01-01T00:00:00Z",
        "2026-01-01T00:00:00.5Z",
        "2026-01-01T00:00:00.50Z",
        "2026-01-01T00:00:00.123Z",
        "2026-01-01T00:00:00.1234Z",
        "2026-01-01T00:00:00.1235Z",
        "2026-01-01T00:00:00.1239Z",
        "2026-01-01T00:00:00.123456Z",
        "2026-01-01T00:00:00.123456789Z",
        "2024-02-29T23:59:59Z",
        "2024-02-29T23:59:59.999Z",
        "2024-02-29T23:59:59+03:30",
        "2024-02-29T23:59:59-05:00",
        "2024-02-29T12:00:00+0530",
        "2024-02-29T12:00:00-0800",
        "2000-02-29T00:00:00Z",
        "1970-01-01T00:00:00.000Z",
        "1969-12-31T23:59:59.500Z",
    ])
    func validStringsMatchFormatter(iso: String) {
        let expected = Self.refFractional.date(from: iso) ?? Self.refPlain.date(from: iso)
        let actual = ISO8601FastParser.parse(iso)
        #expect(actual != nil)
        #expect(actual == expected)
    }

    @Test("rejects invalid dates and malformed strings with nil", arguments: [
        "",
        "not-a-date",
        "2026-01-01T00:00:00.Z",
        "2023-02-29T10:00:00Z",
        "1900-02-29T10:00:00Z",
        "2026-04-31T00:00:00Z",
        "2026-00-01T00:00:00Z",
        "2026-13-01T00:00:00Z",
        "2026-01-00T00:00:00Z",
        "2026-01-01T24:00:00Z",
        "2026-01-01T00:60:00Z",
        "2026-01-01T00:00:61Z",
        "2026-01-01T00:00:00+25:00",
        "2026-01-01T00:00:00+00:60",
        "2026-01-01T00:00:00Zextra",
        "2026-01-01t00:00:00z",
        "2026-01-01",
    ])
    func invalidStringsReturnNil(iso: String) {
        #expect(ISO8601FastParser.parse(iso) == nil)
    }

    @Test("parseDateOrDay accepts bare YYYY-MM-DD as UTC midnight and rejects invalid days")
    func dateOrDayParity() {
        #expect(ISO8601FastParser.parseDateOrDay("2026-09-23") == Self.refDay.date(from: "2026-09-23"))
        #expect(ISO8601FastParser.parseDateOrDay("2024-02-29") == Self.refDay.date(from: "2024-02-29"))
        #expect(ISO8601FastParser.parseDateOrDay("2023-02-29") == nil)
        #expect(ISO8601FastParser.parseDateOrDay("2026-01-01T10:30:00.250Z") == Self.refFractional.date(from: "2026-01-01T10:30:00.250Z"))
    }

    @Test("formatUTC matches ISO8601DateFormatter millisecond rounding across epochs", arguments: [
        0.0,
        1_790_000_000.5,
        1_790_000_000.123,
        1_790_000_000.9994,
        1_790_000_000.9995,
        1_790_000_000.9999,
        -0.5,
        -0.0006,
        -1.25,
        1_709_251_199.0,
    ])
    func formatUTCMatchesFormatter(timestamp: TimeInterval) {
        let date = Date(timeIntervalSince1970: timestamp)
        #expect(ISO8601FastParser.formatUTC(date) == Self.refFractional.string(from: date))
    }

    @Test("callers parse and format identically through ISO8601FastParser")
    func callersWork() {
        #expect(TemplatesCopy.edited("2026-09-21T14:13:20.500Z") != nil)
        #expect(TemplatesCopy.edited("bad-date") == nil)
        #expect(NotePropertyDate.parse("2026-09-21T14:13:20.500Z") == Self.refFractional.date(from: "2026-09-21T14:13:20.500Z"))
        #expect(NotePropertyDate.parse("2026-09-21T14:13:20") == Self.refPlain.date(from: "2026-09-21T14:13:20Z"))
        #expect(NotePropertyDate.encode(Date(timeIntervalSince1970: 1_790_000_000.5)) == "2026-09-21T14:13:20.500Z")
    }
}

// MARK: - 3. @ Mention Indexed Ranking & Shared NSDataDetector

@Suite("@ Mention indexed ranking and date parsing")
struct MentionIndexTests {
    @Test("indexed mention results match unindexed mention results across queries")
    func indexedMatchesTitles() {
        let titles = [
            "Architecture Notes",
            "Mobile Architecture",
            "Sprint Roadmap",
            "Design Architecture Review",
            "İstanbul Guide",
            "Café Menu",
            "Roadmap Q4",
            "Budget 2026",
            "Meeting Tomorrow",
            "Project Alpha",
            "Alpha Release",
            "Alpha Checklist",
            "Alpha Notes 1",
            "Alpha Notes 2",
            "Alpha Notes 3",
            "Alpha Notes 4",
            "Alpha Notes 5",
            "Alpha Notes 6",
            "Alpha Notes 7",
            "Alpha Notes 8",
            "Alpha Notes 9",
            "Alpha Notes 10",
            "Late alpha mention",
        ]
        let index = EditorSuggestions.indexTitles(titles)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0) ?? .current
        let now = calendar.date(from: DateComponents(year: 2026, month: 9, day: 22, hour: 12)) ?? .now

        for query in ["", "alpha", "arch", "tomorrow", "now", "Dec 25 2026", "3:30 pm", "İstanbul", "café", "zzzzzz"] {
            let expected = EditorSuggestions.mention(query: query, titles: titles, now: now, calendar: calendar)
            let actual = EditorSuggestions.mention(query: query, index: index, now: now, calendar: calendar)
            #expect(actual == expected, "mismatch for query '\(query)'")
        }
    }

    @MainActor
    @Test("EditorSession invalidates cached mentionIndex when linkNotes updates")
    func sessionInvalidatesMentionIndex() {
        let session = EditorSession()
        let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
        let block = Block(id: "b1", kind: "paragraph", depth: 0, props: [], inline: [])
        let field = BlockField(block: block, session: session, style: style, alignment: .natural)
        session.focusChanged(to: field)

        session.linkNotes = [
            NoteSummary(id: "1", title: "Zebra Note", folderPath: nil, emoji: nil, createdAt: nil, modifiedAt: nil, aliases: [])
        ]
        field.typeKeys("@zeb")
        #expect(session.suggestions.map(\.id) == ["note:Zebra Note"])

        session.linkNotes = [
            NoteSummary(id: "2", title: "Zephyr Note", folderPath: nil, emoji: nil, createdAt: nil, modifiedAt: nil, aliases: [])
        ]
        field.textView.text = ""
        field.typeKeys("@zep")
        #expect(session.suggestions.map(\.id) == ["note:Zephyr Note"])
    }
}

// MARK: - 4. BlockText.tagPill Cache Correctness

@Suite("BlockText.tagPill bounded cache")
@MainActor
struct TagPillCacheTests {
    private func renderPixels(
        _ attributed: NSAttributedString,
        interface: UIUserInterfaceStyle,
        size: CGSize = CGSize(width: 240, height: 60)
    ) -> [UInt8] {
        let storage = NSTextStorage(attributedString: attributed)
        let manager = NSLayoutManager()
        let container = NSTextContainer(size: size)
        manager.addTextContainer(container)
        storage.addLayoutManager(manager)
        let width = Int(size.width)
        let height = Int(size.height)
        var bytes = [UInt8](repeating: 255, count: width * height * 4)
        bytes.withUnsafeMutableBytes { buffer in
            guard let context = CGContext(
                data: buffer.baseAddress,
                width: width,
                height: height,
                bitsPerComponent: 8,
                bytesPerRow: width * 4,
                space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
            ) else { return }
            context.translateBy(x: 0, y: CGFloat(height))
            context.scaleBy(x: 1, y: -1)
            UIGraphicsPushContext(context)
            UITraitCollection(userInterfaceStyle: interface).performAsCurrent {
                manager.drawGlyphs(forGlyphRange: manager.glyphRange(for: container), at: CGPoint(x: 0, y: 18))
            }
            UIGraphicsPopContext()
        }
        return bytes
    }

    @Test("cached pill preserves light/dark styling and invalidates on font size or color change")
    func pillCacheRespectsStyleDimensions() throws {
        let run = InlineRun(text: "", marks: ["hashTag"], markAttrs: ["hashTag.color": "cobalt"], target: "sprint")
        let smallStyle = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
        let largeStyle = BlockText.Style(font: .systemFont(ofSize: 28), ink: .label, titleExists: nil)

        let first = BlockText.attributed([run], style: smallStyle)
        let second = BlockText.attributed([run], style: smallStyle)
        let firstAttachment = try #require(first.attribute(.attachment, at: 0, effectiveRange: nil) as? NSTextAttachment)
        let secondAttachment = try #require(second.attribute(.attachment, at: 0, effectiveRange: nil) as? NSTextAttachment)
        #expect(firstAttachment.bounds == secondAttachment.bounds)
        #expect(renderPixels(first, interface: .light) == renderPixels(second, interface: .light))
        #expect(renderPixels(first, interface: .dark) == renderPixels(second, interface: .dark))
        #expect(renderPixels(first, interface: .light) != renderPixels(first, interface: .dark))

        // Dynamic Type / font size change must not serve stale cached pill dimensions.
        let large = BlockText.attributed([run], style: largeStyle)
        let largeAttachment = try #require(large.attribute(.attachment, at: 0, effectiveRange: nil) as? NSTextAttachment)
        #expect(largeAttachment.bounds.width > firstAttachment.bounds.width)
        #expect(largeAttachment.bounds.height > firstAttachment.bounds.height)

        // Tag color change (palette and vault tagColors override) must not serve stale cached pixels.
        let roseRun = InlineRun(text: "", marks: ["hashTag"], markAttrs: ["hashTag.color": "rose"], target: "sprint")
        let rose = BlockText.attributed([roseRun], style: smallStyle)
        #expect(renderPixels(rose, interface: .light) != renderPixels(first, interface: .light))

        let plainRun = InlineRun(text: "", marks: ["hashTag"], markAttrs: [:], target: "sprint")
        let emeraldStyle = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil, tagColors: ["sprint": "emerald"])
        let amberStyle = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil, tagColors: ["sprint": "amber"])
        let emerald = BlockText.attributed([plainRun], style: emeraldStyle)
        let amber = BlockText.attributed([plainRun], style: amberStyle)
        #expect(renderPixels(emerald, interface: .light) != renderPixels(amber, interface: .light))
    }
}

// MARK: - 5. InlineTagTracker Incremental Parity

@Suite("InlineTagTracker incremental parity")
@MainActor
struct InlineTagTrackerTests {
    private func para(_ id: String, _ text: String, kind: String = "paragraph") -> Block {
        Block(id: id, kind: kind, depth: 0, props: [], inline: [
            InlineRun(text: text, marks: [], markAttrs: [:], target: nil),
        ])
    }

    private func tagBlock(_ id: String, _ tag: String) -> Block {
        Block(id: id, kind: "paragraph", depth: 0, props: [], inline: [
            InlineRun(text: "", marks: ["hashTag"], markAttrs: ["hashTag.tag": tag], target: tag),
        ])
    }

    @Test("matches full scan across edits, inserts, deletes, splits, merges, reorders, codeBlocks, undo/redo, and note switches")
    func incrementalParityAcrossAllMutations() {
        var tracker = InlineTagTracker()
        func check(_ noteId: String, _ blocks: [Block], _ label: String) {
            let expected = InlineTagSync.tags(in: blocks)
            let actual = tracker.tags(noteId: noteId, in: blocks)
            #expect(actual == expected, "mismatch after \(label)")
        }

        // Initial load
        var blocks: [Block] = [
            para("b0", "Intro with #Alpha"),
            para("b1", "Plain text"),
            tagBlock("b2", "Work"),
            para("b3", "Duplicate #alpha later"),
            para("b4", "#ignored in code", kind: "codeBlock"),
        ]
        check("n1", blocks, "initial load")

        // Plain edit without tags
        blocks[1] = para("b1", "Updated plain text without hashtags")
        check("n1", blocks, "plain edit")

        // Remove first spelling #Alpha -> #alpha in b3 must survive!
        let beforeRemove = blocks
        blocks[0] = para("b0", "Intro without tag")
        check("n1", blocks, "remove first duplicate spelling")

        // Undo back
        blocks = beforeRemove
        check("n1", blocks, "undo")

        // Insert block
        blocks.insert(para("b_new", "Inserted #Beta and #Gamma"), at: 2)
        check("n1", blocks, "insert")

        // Split block b_new into two
        blocks.replaceSubrange(2 ... 2, with: [
            para("b_new", "Inserted #Beta"),
            para("b_split", "and #Gamma"),
        ])
        check("n1", blocks, "split")

        // Merge back
        blocks.replaceSubrange(2 ... 3, with: [
            para("b_new", "Inserted #Beta and #Gamma"),
        ])
        check("n1", blocks, "merge")

        // Turn codeBlock into paragraph (tag appears) and back (tag disappears)
        blocks[5] = para("b4", "#ignored in code", kind: "paragraph")
        check("n1", blocks, "codeBlock -> paragraph")
        blocks[5] = para("b4", "#ignored in code", kind: "codeBlock")
        check("n1", blocks, "paragraph -> codeBlock")

        // Reorder: move b3 (#alpha) before b0 (#Alpha) -> first spelling becomes "alpha"
        let moved = blocks.remove(at: 4)
        blocks.insert(moved, at: 0)
        check("n1", blocks, "reorder")

        // Delete block
        blocks.remove(at: 0)
        check("n1", blocks, "delete")

        // Reload identical blocks
        check("n1", blocks, "identical reload")

        // Switch to another note
        let otherBlocks = [para("x0", "Other #Delta")]
        check("n2", otherBlocks, "note switch")
    }

    @Test("nextTags seeds without writing on open, then tracks additions and removals")
    func nextTagsLifecycle() {
        var tracker = InlineTagTracker()
        let initial = [para("b0", "Hello #One")]

        // Metadata not loaded yet: does not seed
        #expect(tracker.nextTags(noteId: "n1", blocks: initial, noteTags: nil, canEdit: true) == nil)
        // First call with metadata: seeds and returns nil
        #expect(tracker.nextTags(noteId: "n1", blocks: initial, noteTags: ["manual", "One"], canEdit: true) == nil)
        // Adding #Two in body emits ["manual", "One", "Two"]
        let added = [para("b0", "Hello #One #Two")]
        #expect(tracker.nextTags(noteId: "n1", blocks: added, noteTags: ["manual", "One"], canEdit: true) == ["manual", "One", "Two"])
        // Removing #One from body removes it while keeping manual tag
        let removed = [para("b0", "Hello #Two")]
        #expect(tracker.nextTags(noteId: "n1", blocks: removed, noteTags: ["manual", "One", "Two"], canEdit: true) == ["manual", "Two"])
    }
}

// MARK: - 6. MarkdownShortcuts Precompiled Equivalence

@Suite("MarkdownShortcuts precompiled fast-path parity")
struct MarkdownShortcutsParityTests {
    @Test("block rules cover every trigger, whitespace variant, and non-trigger")
    func blockRuleParity() {
        #expect(MarkdownShortcut.block("#\u{00A0}", in: "paragraph") == .init(kind: "heading", level: 1, prefixLength: 2))
        #expect(MarkdownShortcut.block("###### ", in: "paragraph") == .init(kind: "heading", level: 6, prefixLength: 7))
        #expect(MarkdownShortcut.block(" - ", in: "paragraph")?.kind == "bulletListItem")
        #expect(MarkdownShortcut.block(" 12. ", in: "paragraph")?.props == ["start": "12"])
        #expect(MarkdownShortcut.block(" [ ] ", in: "paragraph")?.props == ["checked": "false"])
        #expect(MarkdownShortcut.block(" [x] ", in: "paragraph")?.props == ["checked": "true"])
        #expect(MarkdownShortcut.block("\u{AB} ", in: "paragraph")?.kind == "quote")
        #expect(MarkdownShortcut.block("```ts ", in: "paragraph")?.props == ["language": "typescript"])
        #expect(MarkdownShortcut.block("---", in: "paragraph")?.kind == "divider")
        #expect(MarkdownShortcut.block("\u{2014}-", in: "paragraph")?.kind == "divider")
        #expect(MarkdownShortcut.block("--", in: "paragraph") == nil)
        #expect(MarkdownShortcut.block("hello", in: "paragraph") == nil)
        #expect(MarkdownShortcut.block("# \u{FFFC} ", in: "paragraph") == nil)
        #expect(MarkdownShortcut.block("# ", in: "columnList") == nil)
    }

    @Test("mark rules cover all 7 patterns and reject non-triggers and whitespace-only content")
    func markRuleParity() {
        #expect(MarkdownShortcut.mark("`a`", in: "paragraph")?.mark == "code")
        #expect(MarkdownShortcut.mark("`a` ", in: "paragraph")?.trailing == " ")
        #expect(MarkdownShortcut.mark("**bold**", in: "paragraph")?.mark == "bold")
        #expect(MarkdownShortcut.mark("__bold__", in: "paragraph")?.mark == "bold")
        #expect(MarkdownShortcut.mark("*italic*", in: "paragraph")?.mark == "italic")
        #expect(MarkdownShortcut.mark("_italic_", in: "paragraph")?.mark == "italic")
        #expect(MarkdownShortcut.mark("~~strike~~", in: "paragraph")?.mark == "strike")
        #expect(MarkdownShortcut.mark("**   **", in: "paragraph") == nil)
        #expect(MarkdownShortcut.mark("plain text", in: "paragraph") == nil)
        #expect(MarkdownShortcut.mark("`code`", in: "codeBlock") == nil)
    }
}

// MARK: - 7. NoteFind Single-Run Fast Path & Large-Note Matches

@Suite("NoteFind large-note parity")
struct NoteFindLargeTests {
    @Test("matches single-run, multi-run, and Unicode blocks case-insensitively")
    func noteFindParity() {
        let blocks = [
            Block(id: "0", kind: "paragraph", depth: 0, props: [], inline: [
                InlineRun(text: "Single run Café 🚀", marks: [], markAttrs: [:], target: nil),
            ]),
            Block(id: "1", kind: "paragraph", depth: 0, props: [], inline: [
                InlineRun(text: "Multi ", marks: [], markAttrs: [:], target: nil),
                InlineRun(text: "run café", marks: ["bold"], markAttrs: [:], target: nil),
            ]),
            Block(id: "2", kind: "paragraph", depth: 0, props: [], inline: []),
        ]

        let hits = NoteFind.matches(of: "CAFÉ", in: blocks)
        #expect(hits.map(\.blockIndex) == [0, 1])
        #expect(hits.map(\.line) == ["Single run Café 🚀", "Multi run café"])
    }
}
