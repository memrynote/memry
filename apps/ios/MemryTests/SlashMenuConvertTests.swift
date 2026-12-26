//
//  SlashMenuConvertTests.swift
//  A slash row typed on a line that holds text: a text block type turns that
//  line, and everything else goes after it. Desktop's rule lives in
//  `slash-menu-convert.ts`; both read the Turn into list.
//

import Foundation
import MemryCore
import Synchronization
import Testing
import UIKit

@testable import Memry

private final class RecordingEditor: BlockEditing, @unchecked Sendable {
    let edits = Mutex<[BlockEdit]>([])
    func edit(noteId: String, _ edit: BlockEdit) async throws -> Bool {
        edits.withLock { $0.append(edit) }
        return true
    }
    var all: [BlockEdit] { edits.withLock { $0 } }
}

@MainActor
struct SlashMenuConvertTests {
    private func line(_ text: String, kind: String = "paragraph") -> Block {
        let runs = text.isEmpty ? [] : [InlineRun(text: text, marks: [], markAttrs: [:], target: nil)]
        return Block(id: "a", kind: kind, depth: 0, props: [], inline: runs)
    }

    /// Block `a` holds `text` then `/<query>`, already saved as typing saves
    /// it, and the row `id` is picked. `changes`: how many queued writes the
    /// row makes, each ending in a `didChange`. The session holds its field
    /// and model weakly, so the test holds them.
    private func pick(
        _ id: String, query: String, after text: String, kind: String = "paragraph", changes: Int
    ) async throws -> (edits: [BlockEdit], focus: String?) {
        let editor = RecordingEditor()
        let model = NoteEditorViewModel(noteId: "n1", editor: editor)
        let session = model.session
        session.model = model
        let typed = text + "/" + query
        let target = line(typed, kind: kind)
        session.blocks = { [target] }
        let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
        let field = BlockField(block: target, session: session, style: style, alignment: .natural)
        field.render()
        session.focusChanged(to: field)

        field.textView.text = text
        field.textView.selectedRange = NSRange(location: (text as NSString).length, length: 0)
        field.typeKeys("/" + query)
        let suggestion = try #require(session.suggestions.first { $0.id == "slash:\(id)" })

        var seen = 0
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            session.reload = {
                seen += 1
                if seen == changes { done.resume() }
            }
            session.choose(suggestion)
        }
        withExtendedLifetime((field, model)) {}
        return (editor.all, session.pendingFocus)
    }

    private func inserted(_ edits: [BlockEdit]) -> [String] {
        edits.compactMap { if case let .insertBlock(kind, _, _, _) = $0 { kind } else { nil } }
    }

    @Test func aHeadingRowTurnsTheLineThatHoldsTextAndKeepsIt() async throws {
        let chosen = try await pick("heading_2", query: "h2", after: "Intro ", changes: 2)
        #expect(inserted(chosen.edits).isEmpty)
        // The space before the `/` goes with it, as on desktop.
        #expect(chosen.edits.contains(.replaceText(blockId: "a", text: "Intro", base: "Intro /h2")))
        #expect(chosen.edits.contains(.turnInto(blockId: "a", kind: "heading")))
        #expect(chosen.edits.contains(.setProp(blockId: "a", name: "level", value: "2")))
        #expect(chosen.focus == "a")
    }

    @Test func aChecklistRowTurnsTheLineIntoAPlainCheckbox() async throws {
        let chosen = try await pick("check_list", query: "check", after: "Milk ", changes: 2)
        #expect(inserted(chosen.edits).isEmpty)
        #expect(chosen.edits.contains(.turnInto(blockId: "a", kind: "checkListItem")))
        #expect(chosen.edits.contains(.setProp(blockId: "a", name: "plain", value: "true")))
    }

    @Test func everyTurnIntoTypeConvertsAndNothingElseDoes() {
        let converts = BlockCatalog.rows.filter(\.convertsInPlace).map(\.id)
        #expect(converts == [
            "paragraph", "heading", "heading_2", "heading_3", "bullet_list", "numbered_list",
            "check_list", "toggle_list", "quote", "callout", "code_block",
            "heading_4", "heading_5", "heading_6", "toggle_heading", "toggle_heading_2", "toggle_heading_3", "task",
        ])
    }

    @Test func aDividerRowStillGoesAfterTheLine() async throws {
        let chosen = try await pick("divider", query: "div", after: "Intro ", changes: 1)
        // The divider, then the line the caret goes to.
        #expect(inserted(chosen.edits) == ["divider", "paragraph"])
        #expect(!chosen.edits.contains(.turnInto(blockId: "a", kind: "divider")))
    }

    @Test func aTableRowStillGoesAfterTheLine() async throws {
        let chosen = try await pick("table", query: "tab", after: "Intro ", changes: 1)
        #expect(inserted(chosen.edits) == ["table"])
    }

    /// One line on the real core, in a focused row that re-reads its block
    /// after every write, as the page does (`updateUIView`).
    @MainActor private struct OnCore {
        let vault: TasksTestVault
        let model: NoteEditorViewModel
        let reader: CoreNotesReader
        let field: BlockField
        let noteId: String
        let blockId: String
        var session: EditorSession { model.session }

        /// The block as the core holds it: its type, then its text.
        func line() async throws -> String {
            let blocks = try #require(try await reader.blocks(id: noteId))
            session.blocks = { blocks }
            let block = try #require(blocks.first { $0.id == blockId })
            return "\(block.kind) \(BlockText.shown(block.inline))"
        }

        /// The type and level the toolbar's Turn into shows.
        var shown: String {
            "\(session.focusedKind ?? "none") \(session.focusedLevel.map(String.init) ?? "-")"
        }

        func settle() async {
            session.enqueue {}
            await session.tail?.value
        }
    }

    private func onCore(_ kind: String, _ text: String, level: Int? = nil) async throws -> OnCore {
        let vault = try TasksTestVault()
        let writer = try vault.vault.notesWriter(store: TaskTestKeychain())
        let noteId = try writer.create(title: "Agent Slash", folderPath: nil)
        let blockId = UUID().uuidString.lowercased()
        _ = try writer.editBlock(
            noteId: noteId, edit: .insertBlock(kind: kind, afterBlockId: nil, text: text, newBlockId: blockId)
        )
        if let level {
            _ = try writer.editBlock(noteId: noteId, edit: .setProp(blockId: blockId, name: "level", value: String(level)))
        }
        let editor = CoreBlockEditor(vault: vault.vault, store: TaskTestKeychain(), executor: .shared)
        let model = NoteEditorViewModel(noteId: noteId, editor: editor)
        let session = model.session
        session.model = model
        let reader = CoreNotesReader(vault: vault.vault, executor: .shared)
        let block = try #require(try await reader.blocks(id: noteId)?.first { $0.id == blockId })
        session.blocks = { [block] }
        session.storedBlocks = { try await reader.blocks(id: noteId) }
        let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
        let field = BlockField(block: block, session: session, style: style, alignment: .natural)
        field.render()
        session.focusChanged(to: field)
        session.reload = { [weak session, weak field] in
            guard let session, let field else { return }
            let generation = session.landedWrites
            guard let read = try? await reader.blocks(id: noteId)?.first(where: { $0.id == blockId }) else { return }
            field.receive(read, generation: generation)
        }
        return OnCore(vault: vault, model: model, reader: reader, field: field, noteId: noteId, blockId: blockId)
    }

    /// On the real core: undo puts the line back as it was before the `/`,
    /// in one step, and redo turns it again (desktop's
    /// `slash-menu-convert.integration.test.ts` holds desktop to the same).
    /// The toolbar's Turn into follows: a bullet and a numbered item share
    /// one text view, so no new row takes the caret to read the type.
    @Test(.timeLimit(.minutes(1))) func undoPutsTheLineBackAsItWasBeforeTheSlashAndRedoTurnsItAgain() async throws {
        let core = try await onCore("bulletListItem", "Milk /numbered")
        let field = core.field
        field.textView.text = "Milk "
        field.textView.selectedRange = NSRange(location: 5, length: 0)
        field.typeKeys("/numbered")
        core.session.choose(try #require(core.session.suggestions.first { $0.id == "slash:numbered_list" }))
        await core.settle()
        #expect(try await core.line() == "numberedListItem Milk")
        #expect(core.shown == "numberedListItem -")

        core.session.undo()
        await core.settle()
        #expect(try await core.line() == "bulletListItem Milk")
        #expect(core.shown == "bulletListItem -")

        core.session.redo()
        await core.settle()
        #expect(try await core.line() == "numberedListItem Milk")
        #expect(core.shown == "numberedListItem -")
        withExtendedLifetime(core) {}
    }

    /// The block menu's and the toolbar's Turn into: undo and redo bring the
    /// heading's level back in the toolbar too, as in the block.
    @Test(.timeLimit(.minutes(1))) func undoAndRedoOfATurnIntoShowTheLevelTheLineHas() async throws {
        let core = try await onCore("heading", "Plan", level: 1)
        core.session.turnInto(try #require(InsertableBlock.all.first { $0.kind == "heading" && $0.level == 2 }))
        await core.settle()
        #expect(core.shown == "heading 2")

        core.session.undo()
        await core.settle()
        #expect(core.shown == "heading 1")

        core.session.redo()
        await core.settle()
        #expect(core.shown == "heading 2")
        withExtendedLifetime(core) {}
    }

    private func taskActions(_ core: OnCore) throws -> NoteTaskActions {
        _ = try core.vault.project()
        try core.vault.vault.settings(store: TaskTestKeychain())
            .set(path: "editor.convertChecklistsToTasks", json: "false")
        let actions = NoteTaskActions(
            noteId: core.noteId,
            tasks: CoreNoteTasks(vault: core.vault.vault, store: TaskTestKeychain(), executor: .shared)
        )
        let bridge = NoteTaskBridge.note(tasks: actions, editor: core.model, router: nil) {}
        core.session.convertChecklist = bridge.convert
        core.session.convertTypedChecklist = bridge.convertTyped
        core.session.applyTaskCommand = bridge.applyTaskCommand
        core.session.replayTaskCommand = bridge.replayTaskCommand
        return actions
    }

    private func choose(_ id: String, query: String, prefix: String, in core: OnCore) throws {
        let field = core.field
        core.session.focusChanged(to: field)
        field.textView.text = prefix
        field.textView.selectedRange = NSRange(location: (prefix as NSString).length, length: 0)
        field.typeKeys("/" + query)
        core.session.choose(try #require(core.session.suggestions.first { $0.id == "slash:" + id }))
    }

    @Test func staleTaskCommandDoesNotReplaceTheTaskAnotherPaneCreated() async throws {
        let core = try await onCore("paragraph", "Milk")
        _ = try taskActions(core)
        let writer = try core.vault.vault.notesWriter(store: TaskTestKeychain())
        _ = try writer.editBlock(noteId: core.noteId, edit: .turnInto(blockId: core.blockId, kind: "checkListItem"))
        let id = try #require(try core.vault.tasks.convertChecklistItem(
            noteId: core.noteId, blockId: core.blockId, localNow: "2026-01-01T12:00:00"
        ))
        let original = try await core.reader.blocks(id: core.noteId)
        try choose("task", query: "task", prefix: "Milk ", in: core)
        await core.settle()
        #expect(try await core.reader.blocks(id: core.noteId) == original)
        #expect(try core.vault.tasks.get(id: id)?.sourceNoteId == core.noteId)
        #expect(try core.vault.tasks.all().count == 1)
    }

    @Test func slashTaskKeepsPeerTextWhenTheDirtyRowReceivesARead() async throws {
        let core = try await onCore("paragraph", "Milk")
        _ = try taskActions(core)
        let field = core.field
        field.textView.selectedRange = NSRange(location: 4, length: 0)
        field.typeKeys(" and eggs /task")

        let peer = try core.vault.vault.notesWriter(store: TaskTestKeychain())
        _ = try peer.editBlock(noteId: core.noteId, edit: .replaceText(
            blockId: core.blockId, text: "Buy Milk", base: "Milk"
        ))
        await core.session.reload()
        try #require(BlockText.shown(field.block.inline) == "Buy Milk")
        try #require(field.textView.text == "Milk and eggs /task")
        core.session.choose(try #require(core.session.suggestions.first { $0.id == "slash:task" }))
        await core.settle()

        let task = try #require(try core.vault.tasks.all().first)
        #expect(task.title == "Buy Milk and eggs")
        core.session.undo()
        await core.settle()
        #expect(try await core.line() == "paragraph Buy Milk and eggs")
    }

    @Test func teardownSavesATitleEvenWhenTaskCreationRejectsIt() async throws {
        var core: OnCore? = try await onCore("paragraph", "")
        let (vault, noteId, blockId, actions, write) = try await leaveDraft(try #require(core))
        core = nil
        await write.value

        #expect(actions.failure != nil)
        let reopened = CoreNotesReader(vault: vault.vault, executor: .shared)
        let block = try #require(try await reopened.blocks(id: noteId)?.first { $0.id == blockId })
        #expect(block.kind == "checkListItem")
        #expect(BlockText.shown(block.inline) == String(repeating: "a", count: 4096))
        #expect(try vault.tasks.all().isEmpty)

        let writer = try vault.vault.notesWriter(store: TaskTestKeychain())
        _ = try writer.editBlock(noteId: noteId, edit: .replaceText(
            blockId: blockId, text: "Book tickets", base: BlockText.shown(block.inline)
        ))
        let id = try #require(await actions.convert(blockId: blockId))
        #expect(try vault.tasks.get(id: id)?.title == "Book tickets")
    }

    private func leaveDraft(_ core: OnCore) async throws -> (
        TasksTestVault, String, String, NoteTaskActions, Task<Void, Never>
    ) {
        let actions = try taskActions(core)
        try choose("task", query: "task", prefix: "", in: core)
        await core.settle()
        try #require(try await core.line() == "checkListItem ")
        core.field.typeKeys(String(repeating: "a", count: 4096))
        try #require(core.field.dirty)
        EditableBlockView.dismantleUIView(core.field.textView, coordinator: core.field)
        return (core.vault, core.noteId, core.blockId, actions, try #require(core.session.tail))
    }

    @Test func completingAnEmptyTaskDraftKeepsWikiLinkTextInTheTaskAndNote() async throws {
        let core = try await onCore("paragraph", "")
        _ = try taskActions(core)
        try choose("task", query: "task", prefix: "", in: core)
        await core.settle()
        try #require(try await core.line() == "checkListItem ")

        let title = "Book [[Trip plan]]"
        core.field.typeKeys(title)
        try #require(core.field.textView.text == title)
        core.field.textViewDidEndEditing(core.field.textView)
        await core.settle()

        let saved = try #require(try await core.reader.blocks(id: core.noteId)?.first { $0.id == core.blockId })
        #expect(saved.kind == "taskBlock")
        #expect(saved.props.first { $0.name == "title" }?.value == title)
        let id = try #require(saved.props.first { $0.name == "taskId" }?.value)
        let task = try #require(try core.vault.tasks.get(id: id))
        #expect(task.title == title)
        #expect(task.sourceNoteId == core.noteId)

        core.session.undo()
        await core.settle()
        #expect(try await core.line() == "checkListItem " + title)
        #expect(try core.vault.tasks.get(id: id) == nil)
        core.session.redo()
        await core.settle()
        #expect(try core.vault.tasks.get(id: id)?.title == title)
    }

    @Test func aPeerInlineNodeLeavesTheDraftAsASavedCheckbox() async throws {
        let core = try await onCore("paragraph", "")
        _ = try taskActions(core)
        try choose("task", query: "task", prefix: "", in: core)
        await core.settle()
        try #require(try await core.line() == "checkListItem ")

        let peer = try core.vault.vault.notesWriter(store: TaskTestKeychain())
        let literal = "[[Trip plan]]"
        _ = try peer.editBlock(noteId: core.noteId, edit: .replaceText(
            blockId: core.blockId, text: literal, base: ""
        ))
        _ = try peer.editBlock(noteId: core.noteId, edit: .insertInline(
            blockId: core.blockId, start: 0, end: UInt32(literal.utf8.count),
            kind: "wikiLink", text: "", attrs: ["target": "Trip plan"]
        ))
        await core.session.reload()
        try #require(core.field.block.inline.contains { $0.markAttrs["wikiLink.target"] == "Trip plan" })
        core.field.textView.selectedRange = NSRange(location: 0, length: 0)
        core.field.typeKeys("Book ")
        core.field.textViewDidEndEditing(core.field.textView)
        await core.settle()

        let saved = try #require(try await core.reader.blocks(id: core.noteId)?.first { $0.id == core.blockId })
        #expect(saved.kind == "checkListItem")
        #expect(saved.inline.map(\.text).joined() == "Book ")
        #expect(saved.inline.contains { $0.markAttrs["wikiLink.target"] == "Trip plan" })
        #expect(try core.vault.tasks.all().isEmpty)
    }

    @Test func failedTaskCommandLeavesTheSavedLineIntact() async throws {
        let core = try await onCore("paragraph", "Milk")
        let actions = try taskActions(core)
        let original = try await core.reader.blocks(id: core.noteId)
        try choose("task", query: "task", prefix: String(repeating: "a", count: 4096) + " ", in: core)
        await core.settle()
        #expect(actions.failure != nil)
        #expect(try await core.reader.blocks(id: core.noteId) == original)
        #expect(try core.vault.tasks.all().isEmpty)
    }

    @Test(arguments: [false, true])
    func abandonedTaskDraftDoesNotConvertTheSameBlockAfterCheck(undo: Bool) async throws {
        let core = try await onCore("paragraph", "")
        _ = try taskActions(core)
        try choose("task", query: "task", prefix: "", in: core)
        await core.settle()
        #expect(try await core.line() == "checkListItem ")
        if undo {
            core.session.undo()
            await core.settle()
            #expect(try await core.line() == "paragraph ")
        }
        try choose("check_list", query: "check", prefix: "", in: core)
        await core.settle()
        core.field.typeKeys("Milk")
        core.field.textViewDidEndEditing(core.field.textView)
        await core.settle()
        #expect(try await core.line() == "checkListItem Milk")
    }

    @Test(arguments: [false, true])
    func taskCommandLinksTheLineEvenWithAutomaticConversionOff(startsEmpty: Bool) async throws {
        let title = "Book tickets"
        let prefix = startsEmpty ? "" : "\(title) "
        let core = try await onCore("paragraph", prefix + "/task")
        let actions = try taskActions(core)

        let field = core.field
        field.textView.text = prefix
        field.textView.selectedRange = NSRange(location: (prefix as NSString).length, length: 0)
        field.typeKeys("/task")
        core.session.choose(try #require(core.session.suggestions.first { $0.id == "slash:task" }))
        await core.settle()

        if startsEmpty {
            #expect(try await core.line() == "checkListItem ")
            field.typeKeys(title)
            field.textViewDidEndEditing(field.textView)
            await core.settle()
        }

        let blocks = try #require(try await core.reader.blocks(id: core.noteId))
        let line = try #require(blocks.first { $0.id == core.blockId })
        #expect(line.kind == "taskBlock")
        let id = try #require(line.props.first { $0.name == "taskId" }?.value)
        let task = try #require(try core.vault.tasks.get(id: id))
        #expect(task.title == title)
        #expect(task.sourceNoteId == core.noteId)
        #expect(task.linkedNoteIds == [core.noteId])
        #expect(actions.failure == nil)

        core.session.undo()
        await core.settle()
        #expect(try await core.line() == (startsEmpty ? "checkListItem " : "paragraph ") + title)
        #expect(try core.vault.tasks.get(id: id) == nil)

        if startsEmpty {
            core.session.undo()
            await core.settle()
            #expect(try await core.line() == "checkListItem ")
            #expect(try core.vault.tasks.get(id: id) == nil)

            core.session.undo()
            await core.settle()
            #expect(try await core.line() == "paragraph ")

            core.session.redo()
            await core.settle()
            #expect(try await core.line() == "checkListItem ")
            core.session.redo()
            await core.settle()
            #expect(try await core.line() == "checkListItem " + title)
            #expect(try core.vault.tasks.get(id: id) == nil)
        }
        core.session.redo()
        await core.settle()
        let restored = try #require(try await core.reader.blocks(id: core.noteId)?.first { $0.id == core.blockId })
        #expect(restored.kind == "taskBlock")
        #expect(restored.props.first { $0.name == "taskId" }?.value == id)
        #expect(try core.vault.tasks.get(id: id)?.linkedNoteIds == [core.noteId])
    }

    @Test func aRowOnAnEmptyLineStillTurnsIt() async throws {
        let chosen = try await pick("quote", query: "quo", after: "", changes: 2)
        #expect(inserted(chosen.edits).isEmpty)
        #expect(chosen.edits.contains(.turnInto(blockId: "a", kind: "quote")))
    }
}
