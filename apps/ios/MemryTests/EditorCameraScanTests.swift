//
//  EditorCameraScanTests.swift
//  #6120: the system's Scan Text in a block, driven the way UIKit drives it
//  (`UIKeyboardCameraSession`, iOS 27.2): the camera's text arrives as
//  marked text, Insert is `unmarkText` with the preview in place, Cancel
//  empties the preview first. The Simulator has no camera, so the scan
//  starts through `beginCameraScan`. Over the real core: the preview is
//  never written, Insert writes literal paragraphs as one undo step, and a
//  peer's edit made meanwhile survives either way.
//

import Foundation
import MemryCore
import Testing
import UIKit

@testable import Memry

@Suite("Editor camera Scan Text", .serialized)
@MainActor
struct EditorCameraScanTests {
    private struct Fixture {
        let vault: TasksTestVault
        let noteId: String
        let writer: NotesWriter
        let reader: CoreNotesReader
        let model: NoteEditorViewModel
        let session: EditorSession
        let center: NotificationCenter
        let field: BlockField
        let window: UIWindow
        @MainActor var view: BlockTextView { field.textView }
    }

    /// A note whose one paragraph `p1` holds `text`, its row first responder
    /// in a window with the caret at `caret` (the end by default).
    private func fixture(_ text: String = "see ", caret: Int? = nil) async throws -> Fixture {
        let vault = try TasksTestVault()
        let writer = try vault.vault.notesWriter(store: TaskTestKeychain())
        let noteId = try writer.create(title: "Receipts", folderPath: nil)
        _ = try writer.editBlock(
            noteId: noteId, edit: .insertBlock(kind: "paragraph", afterBlockId: nil, text: text, newBlockId: "p1")
        )
        let reader = CoreNotesReader(vault: vault.vault, executor: .shared)
        let editor = CoreBlockEditor(vault: vault.vault, store: TaskTestKeychain(), executor: .shared)
        let model = NoteEditorViewModel(noteId: noteId, editor: editor)
        // A private center: the app-wide one reaches every suite's editors.
        let center = NotificationCenter()
        let session = EditorSession(notifications: center)
        session.model = model
        let block = try #require(try await reader.blocks(id: noteId)?.first)
        let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
        let field = BlockField(block: block, session: session, style: style, alignment: .natural)
        field.render()
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 400, height: 200)
        window.rootViewController = UIViewController()
        field.textView.delegate = field
        field.textView.frame = CGRect(x: 0, y: 40, width: 400, height: 60)
        window.rootViewController?.view.addSubview(field.textView)
        window.makeKeyAndVisible()
        #expect(field.textView.becomeFirstResponder())
        field.textView.selectedRange = NSRange(location: caret ?? (text as NSString).length, length: 0)
        let read = try #require(try await reader.blocks(id: noteId))
        session.blocks = { read }
        return Fixture(
            vault: vault, noteId: noteId, writer: writer, reader: reader, model: model,
            session: session, center: center, field: field, window: window
        )
    }

    /// What the camera shows as it reads, one update per string.
    private func preview(_ fix: Fixture, _ updates: String...) {
        for text in updates {
            fix.view.setMarkedText(text, selectedRange: NSRange(location: (text as NSString).length, length: 0))
        }
    }

    /// Insert: UIKit ends the scan with the preview in place.
    private func insert(_ fix: Fixture) { fix.view.unmarkText() }

    /// Cancel: UIKit empties the preview, then ends the scan.
    private func cancel(_ fix: Fixture) {
        fix.view.setMarkedText("", selectedRange: NSRange())
        fix.view.unmarkText()
    }

    /// Every queued write landed, including ones a write queued.
    private func settle(_ session: EditorSession) async {
        var last: Task<Void, Never>?
        while let tail = session.tail, tail != last {
            last = tail
            await tail.value
        }
    }

    private func texts(_ fix: Fixture) async throws -> [String] {
        try #require(try await fix.reader.blocks(id: fix.noteId)).map { BlockText.shown($0.inline) }
    }

    /// `p1` redrawn from the core, as a sync pass redraws a row.
    private func redraw(_ fix: Fixture) async throws {
        let block = try #require(try await fix.reader.blocks(id: fix.noteId)?.first { $0.id == "p1" })
        fix.field.receive(block, generation: fix.session.drawnGeneration())
    }

    @Test func insert_puts_one_line_in_at_the_caret_as_one_undo_step() async throws {
        let fix = try await fixture("see  later", caret: 4)
        defer { fix.window.isHidden = true }

        fix.view.beginCameraScan()
        preview(fix, "Tot", "Total 12.5", "Total 12.50")
        await settle(fix.session)
        #expect(try await texts(fix) == ["see  later"], "the preview is never written")
        insert(fix)
        await settle(fix.session)

        #expect(try await texts(fix) == ["see Total 12.50 later"])
        #expect(!fix.view.cameraScanning)
        #expect(fix.view.markedTextRange == nil)
        #expect(fix.session.history.undoable.count == 1)
        fix.session.undo()
        await settle(fix.session)
        #expect(try await texts(fix) == ["see  later"])
    }

    @Test func typing_before_the_scan_is_its_own_undo_step() async throws {
        let fix = try await fixture("see ")
        defer { fix.window.isHidden = true }
        fix.view.insertText("the ")
        #expect(fix.field.dirty)

        fix.view.beginCameraScan()
        preview(fix, "receipt")
        insert(fix)
        await settle(fix.session)

        #expect(try await texts(fix) == ["see the receipt"])
        #expect(fix.session.history.undoable.count == 2)
        fix.session.undo()
        await settle(fix.session)
        #expect(try await texts(fix) == ["see the "], "undo takes back the scan, not the typing")
    }

    @Test func several_lines_go_in_as_literal_paragraphs() async throws {
        let fix = try await fixture("see ")
        defer { fix.window.isHidden = true }

        fix.view.beginCameraScan()
        preview(fix, "- a\n# b\n**x**\n[[y]]")
        insert(fix)
        await settle(fix.session)

        let blocks = try #require(try await fix.reader.blocks(id: fix.noteId))
        #expect(blocks.map { BlockText.shown($0.inline) } == ["see ", "- a", "# b", "**x**", "[[y]]"])
        #expect(blocks.map(\.kind) == Array(repeating: "paragraph", count: 5), "no Markdown is read into the lines")
        #expect(fix.session.history.undoable.count == 1)
    }

    @Test func cancel_leaves_the_note_and_the_view_as_they_were() async throws {
        let fix = try await fixture("see  later", caret: 4)
        defer { fix.window.isHidden = true }

        fix.view.beginCameraScan()
        preview(fix, "Total")
        cancel(fix)
        await settle(fix.session)

        #expect(try await texts(fix) == ["see  later"])
        #expect(fix.view.text == "see  later")
        #expect(fix.view.selectedRange == NSRange(location: 4, length: 0))
        #expect(!fix.view.cameraScanning)
        #expect(!fix.field.dirty)
        #expect(fix.session.history.undoable.isEmpty)
    }

    @Test func a_preview_over_a_selection_gives_the_selected_text_back_on_cancel() async throws {
        let fix = try await fixture("Hello world")
        defer { fix.window.isHidden = true }
        fix.view.selectedRange = NSRange(location: 6, length: 5)

        fix.view.beginCameraScan()
        preview(fix, "X")
        #expect(fix.view.text == "Hello X")
        cancel(fix)
        await settle(fix.session)

        #expect(fix.view.text == "Hello world")
        #expect(try await texts(fix) == ["Hello world"])
    }

    @Test(arguments: [true, false])
    func a_peer_edit_during_the_scan_is_kept(inserting: Bool) async throws {
        let fix = try await fixture("see ")
        defer { fix.window.isHidden = true }

        fix.view.beginCameraScan()
        // Another device types while the camera is up, before it reads anything.
        _ = try fix.writer.editBlock(noteId: fix.noteId, edit: .setText(blockId: "p1", text: "PEER see "))
        try await redraw(fix)
        preview(fix, "Hello")
        if inserting { insert(fix) } else { cancel(fix) }
        await settle(fix.session)

        #expect(try await texts(fix) == [inserting ? "PEER see Hello" : "PEER see "])
        #expect(fix.view.text == "PEER see ", "the peer's edit is drawn once the scan ends")
        // The next typing goes from the drawn text, so it keeps the peer's edit.
        fix.view.selectedRange = NSRange(location: 0, length: 0)
        fix.view.insertText("Z")
        fix.session.commit(fix.field)
        await settle(fix.session)
        #expect(try await texts(fix).first?.hasPrefix("ZPEER see ") == true)
    }

    @Test func focus_leaving_mid_scan_commits_nothing() async throws {
        let fix = try await fixture("see ")
        defer { fix.window.isHidden = true }

        fix.view.beginCameraScan()
        preview(fix, "Total")
        #expect(fix.view.resignFirstResponder())
        await settle(fix.session)

        #expect(try await texts(fix) == ["see "])
        #expect(fix.view.text == "see ")
        #expect(fix.view.markedTextRange == nil)
        #expect(!fix.view.cameraScanning)
        #expect(fix.session.history.undoable.isEmpty)
    }

    /// A toolbar button commits the block; one the dimming view lets
    /// through must not write the preview either.
    @Test func a_toolbar_commit_mid_scan_writes_nothing() async throws {
        let fix = try await fixture("see ")
        defer { fix.window.isHidden = true }

        fix.view.beginCameraScan()
        preview(fix, "Total")
        fix.session.commit(fix.field)
        await settle(fix.session)
        #expect(try await texts(fix) == ["see "])

        cancel(fix)
        await settle(fix.session)
        #expect(try await texts(fix) == ["see "])
        #expect(fix.session.history.undoable.isEmpty)
    }

    @Test func the_app_leaving_mid_scan_writes_nothing() async throws {
        let fix = try await fixture("see ")
        defer { fix.window.isHidden = true }

        fix.view.beginCameraScan()
        preview(fix, "Total")
        fix.center.post(name: UIScene.willDeactivateNotification, object: fix.window.windowScene)
        await settle(fix.session)

        #expect(try await texts(fix) == ["see "])
        #expect(!fix.field.dirty)
    }

    @Test func a_key_typed_mid_scan_ends_it_with_that_text() async throws {
        let fix = try await fixture("see ")
        defer { fix.window.isHidden = true }

        fix.view.beginCameraScan()
        fix.view.insertText("Total")
        await settle(fix.session)

        #expect(try await texts(fix) == ["see Total"])
        #expect(!fix.view.cameraScanning)
        #expect(fix.session.history.undoable.count == 1)
    }

    // MARK: Starting it

    /// The paperclip's, the `+` grid's and the slash menu's Scan text: no
    /// picker, no sheet; the Simulator, with no camera input, starts nothing.
    @Test func scan_text_opens_no_picker_and_writes_nothing_without_a_camera() async throws {
        let fix = try await fixture("see ")
        defer { fix.window.isHidden = true }
        var opened: EditorAttachmentSource?
        fix.session.attach = { opened = $0 }

        fix.session.openAttachment(.scanText)
        // The start runs on the next turn, after a panel gives the keys back.
        try await Task.sleep(for: .milliseconds(100))
        await settle(fix.session)

        #expect(opened == nil)
        #expect(!fix.view.cameraScanning)
        #expect(try await texts(fix) == ["see "])
        #expect(!fix.session.scansText, "no Scan text row is offered here")
    }

    @Test func a_block_asked_to_scan_starts_as_it_takes_the_caret() async throws {
        let fix = try await fixture("")
        defer { fix.window.isHidden = true }
        let read = try #require(try await fix.reader.blocks(id: fix.noteId))

        await fix.model.focusBody(in: read, atEnd: true, scanning: true)
        #expect(fix.model.session.scanOnFocus == "p1", "the empty last line takes the scan")

        fix.session.scanOnFocus = "p1"
        fix.session.focusChanged(to: fix.field)
        #expect(fix.session.scanOnFocus == nil, "one scan per request")
    }

    @Test func a_note_opened_to_scan_keeps_its_title_from_the_caret_until_a_block_takes_it() {
        let memory = EditorFocusMemory()
        memory.scanTextOnOpen("n1")
        #expect(!memory.titleMayAutofocus("n1"))
        #expect(memory.titleMayAutofocus("n2"))
        memory.forget()
        #expect(memory.titleMayAutofocus("n1"))
        #expect(memory.scanNoteId == nil)
    }
}
