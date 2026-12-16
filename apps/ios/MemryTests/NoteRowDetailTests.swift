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
    private func run(_ text: String, _ marks: [String] = [], target: String? = nil) -> InlineRun {
        InlineRun(text: text, marks: marks, markAttrs: [:], target: target)
    }

    private func detail(_ runs: [InlineRun], tags: [String] = []) -> NoteRowDetail {
        NoteRowDetail(NoteListDetail(noteId: "n1", preview: runs, tags: tags))
    }

    @Test func marks_are_drawn_and_nothing_links() {
        let detail = detail(
            [run("ship "), run("today", ["bold"]), run(" see "), run("docs", ["link"], target: "https://example.com")],
            tags: ["work", "ideas", "later"]
        )

        #expect(String(detail.preview.characters) == "ship today see docs")
        #expect(detail.preview.runs.allSatisfy { $0.link == nil })
        let bold = detail.preview.runs.first { String(detail.preview[$0.range].characters) == "today" }
        #expect(bold?.font == Tokens.Typography.caption.font.bold())
        #expect(detail.tags == ["work", "ideas"])
    }

    @Test func literal_wiki_links_show_their_words_and_code_stays_literal() {
        let detail = detail([
            run("For the [[Meal plan]] and [[Work/Plan|the plan]] "),
            run("[[raw]]", ["code"]),
        ])

        #expect(String(detail.preview.characters) == "For the Meal plan and the plan [[raw]]")
    }
}
