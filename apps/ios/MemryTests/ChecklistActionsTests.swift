import Foundation
import MemryCore
import Testing

@testable import Memry

@MainActor
@Suite("Checklist actions", .serialized)
struct ChecklistActionsTests {
    private static let sourceDay = "2099-06-15"
    private static let targetDay = "2099-06-18"

    /// Reads the live blocks of a journal day directly through the real core.
    private static func blocks(in vault: JournalTestVault, date: String) throws -> [Block] {
        guard let id = try vault.journal.entryId(date: date) else { return [] }
        return try vault.vault.notes().blocks(id: id) ?? []
    }

    private static func prop(_ name: String, on block: Block?) -> String? {
        block?.props.first { $0.name == name }?.value
    }

    /// Waits for `condition` to hold while `EditorSession`'s queued work finishes. The deadline
    /// guards a condition that never comes: a shard on a CI runner stretched this test to 21 and
    /// 34 seconds, and a 3 s deadline ended it before the queued write had landed (#3967).
    private static func waitUntil(
        timeout: Duration = .seconds(30),
        _ condition: @MainActor () throws -> Bool
    ) async throws {
        let deadline = ContinuousClock.now + timeout
        while ContinuousClock.now < deadline {
            if try condition() { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        #expect(try condition())
    }

    @Test func canceling_and_restoring_a_checklist_item_persists_and_supports_undo_and_redo() async throws {
        let vault = try JournalTestVault(today: Self.sourceDay)
        _ = try vault.journal.editDay(
            date: Self.sourceDay,
            edit: .insertBlock(kind: "checkListItem", afterBlockId: nil, text: "Book flights", newBlockId: "c1")
        )
        _ = try vault.journal.editDay(
            date: Self.sourceDay,
            edit: .setProp(blockId: "c1", name: "checked", value: "true")
        )
        _ = await vault.store.loadDay(Self.sourceDay)

        let bridge = JournalNoteBridge(store: vault.store, date: Self.sourceDay)
        let model = NoteEditorViewModel(noteId: "j\(Self.sourceDay)", editor: bridge)
        let session = model.session
        session.model = model
        var liveBlocks = try Self.blocks(in: vault, date: Self.sourceDay)
        session.blocks = { liveBlocks }
        session.reload = { liveBlocks = (try? Self.blocks(in: vault, date: Self.sourceDay)) ?? [] }

        // Cancel a checked item: sets canceled=true and clears checked=false.
        session.toggleChecklistCanceled("c1")
        try await Self.waitUntil {
            let block = liveBlocks.first { $0.id == "c1" }
            return Self.prop("canceled", on: block) == "true" && Self.prop("checked", on: block) == "false"
        }

        // Undo restores both props (canceled=false and checked=true).
        session.undo()
        try await Self.waitUntil {
            let block = liveBlocks.first { $0.id == "c1" }
            return Self.prop("canceled", on: block) == "false" && Self.prop("checked", on: block) == "true"
        }

        // Redo reapplies both props.
        session.redo()
        try await Self.waitUntil {
            let block = liveBlocks.first { $0.id == "c1" }
            return Self.prop("canceled", on: block) == "true" && Self.prop("checked", on: block) == "false"
        }

        // Tapping the checkbox box on a canceled item restores it rather than checking it.
        session.toggleChecklistBox("c1")
        try await Self.waitUntil {
            let block = liveBlocks.first { $0.id == "c1" }
            return Self.prop("canceled", on: block) == "false" && Self.prop("checked", on: block) == "false"
        }
    }

    @Test func moving_a_checklist_item_to_another_journal_day_moves_props_and_children() async throws {
        let vault = try JournalTestVault(today: Self.sourceDay)
        _ = try vault.journal.editDay(
            date: Self.sourceDay,
            edit: .insertBlock(kind: "checkListItem", afterBlockId: nil, text: "Call dentist", newBlockId: "c1")
        )
        _ = try vault.journal.editDay(
            date: Self.sourceDay,
            edit: .setProp(blockId: "c1", name: "canceled", value: "true")
        )
        _ = try vault.journal.editDay(
            date: Self.sourceDay,
            edit: .insertBlock(kind: "paragraph", afterBlockId: "c1", text: "Ask about Friday", newBlockId: "child1")
        )
        _ = try vault.journal.editDay(date: Self.sourceDay, edit: .indent(blockId: "child1"))
        _ = await vault.store.loadDay(Self.sourceDay)

        let bridge = JournalNoteBridge(store: vault.store, date: Self.sourceDay)
        let model = NoteEditorViewModel(noteId: "j\(Self.sourceDay)", editor: bridge)
        let session = model.session
        session.model = model
        var liveBlocks = try Self.blocks(in: vault, date: Self.sourceDay)
        session.blocks = { liveBlocks }
        session.reload = { liveBlocks = (try? Self.blocks(in: vault, date: Self.sourceDay)) ?? [] }
        session.appendToJournalDay = { snapshot, targetDate in
            try await vault.store.appendBlockSnapshot(snapshot, toDate: targetDate)
        }
        var movedTo: String?
        session.onMovedToJournalDay = { movedTo = $0 }

        #expect(session.canMoveBlockToJournal("c1"))
        let beforeGeneration = vault.store.generation

        session.requestMoveToJournal("c1")
        #expect(session.moveToJournalRequest == BlockMoveRequest(blockId: "c1"))
        session.moveToJournalDay(Self.targetDay)

        try await Self.waitUntil { movedTo == Self.targetDay && liveBlocks.isEmpty }

        #expect(session.failure == nil)
        #expect(vault.store.generation > beforeGeneration)
        #expect(vault.store.cachedDay(Self.targetDay) != nil)

        let targetBlocks = try Self.blocks(in: vault, date: Self.targetDay)
        let moved = try #require(targetBlocks.first { $0.id == "c1" })
        #expect(moved.kind == "checkListItem")
        #expect(Self.prop("canceled", on: moved) == "true")
        #expect(moved.inline.map(\.text).joined() == "Call dentist")

        let movedChild = try #require(targetBlocks.first { $0.id == "child1" })
        #expect(movedChild.depth == 1)
        #expect(movedChild.inline.map(\.text).joined() == "Ask about Friday")
    }

    @Test func move_to_journal_defaults_and_quick_picks() {
        // From a journal day: default to next day, omit the current day from quick picks.
        #expect(MoveToJournalDefaults.initialDate(currentJournalDate: "2099-06-15", today: "2099-06-15") == "2099-06-16")
        let fromToday = MoveToJournalDefaults.quickPicks(currentJournalDate: "2099-06-15", today: "2099-06-15")
        #expect(fromToday.map(\.id) == ["tomorrow", "nextWeek"])
        #expect(fromToday.map(\.date) == ["2099-06-16", "2099-06-22"])

        // From a note: default to today, offer Today, Tomorrow, Next week.
        #expect(MoveToJournalDefaults.initialDate(currentJournalDate: nil, today: "2099-06-15") == "2099-06-15")
        let fromNote = MoveToJournalDefaults.quickPicks(currentJournalDate: nil, today: "2099-06-15")
        #expect(fromNote.map(\.id) == ["today", "tomorrow", "nextWeek"])
    }
}
