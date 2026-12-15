//
//  NoteRowDetailTests.swift
//  #6317: the detailed note row draws its preview's marks, not markdown
//  syntax, and its words never open a link of their own.
//

import Foundation
import MemryCore
import SwiftUI
import Testing

@testable import Memry

@Suite("Detailed note row")
@MainActor
struct NoteRowDetailTests {
    private let note = NoteSummary(
        id: "n1",
        title: "Plan",
        folderPath: nil,
        emoji: nil,
        createdAt: nil,
        modifiedAt: nil,
        aliases: []
    )

    @Test func the_preview_is_rendered_text_with_no_links() {
        let detail = NoteRowDetail(note: note, detail: NoteListDetail(
            noteId: "n1",
            preview: [
                InlineRun(text: "ship ", marks: [], markAttrs: [:], target: nil),
                InlineRun(text: "today", marks: ["bold"], markAttrs: [:], target: nil),
                InlineRun(text: " see ", marks: [], markAttrs: [:], target: nil),
                InlineRun(text: "docs", marks: ["link"], markAttrs: [:], target: "https://example.com"),
            ],
            tags: ["work", "ideas", "later"]
        ))

        #expect(String(detail.preview.characters) == "ship today see docs")
        #expect(detail.preview.runs.allSatisfy { $0.link == nil })
        #expect(detail.preview.runs.contains { $0.font != nil }, "the bold run carries its own font")
        #expect(detail.tags == ["work", "ideas"])
    }

    @Test func literal_wiki_links_read_as_their_label_and_code_stays_literal() {
        let detail = NoteRowDetail(note: note, detail: NoteListDetail(
            noteId: "n1",
            preview: [
                InlineRun(text: "For the [[Meal plan]] and [[Work/Plan|the plan]] ", marks: [], markAttrs: [:], target: nil),
                InlineRun(text: "[[raw]]", marks: ["code"], markAttrs: [:], target: nil),
            ],
            tags: []
        ))

        #expect(String(detail.preview.characters) == "For the Meal plan and the plan [[raw]]")
    }

    @Test func a_note_with_no_detail_has_an_empty_preview() {
        let detail = NoteRowDetail(note: note, detail: nil)

        #expect(detail.preview.characters.isEmpty)
        #expect(detail.tags.isEmpty)
        #expect(detail.meta.isEmpty)
    }
}
