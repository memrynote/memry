//
//  EditorScanIntegrationTests.swift
//  Lens step 06 (#5979). Scanned text and an attachment's OCR go into the
//  body through the editor's session over the real core: one paragraph at
//  the caret, several as blocks, one undo step each, a peer's concurrent
//  typing kept, and an attachment's text below its block.
//

import Foundation
import MemryCore
import Testing
import UIKit

@testable import Memry

private struct FixedOCR: LensTextRecognizing {
    let text: String

    func recognize(image: UIImage) async throws -> LensOCRPage {
        LensOCRPage(pageIndex: 0, lines: [], fullText: text)
    }

    func recognize(images: [UIImage], onProgress: (@Sendable (Int, Int) -> Void)?) async throws -> LensOCRDocument {
        LensOCRDocument(pages: [try await recognize(image: UIImage())])
    }

    func recognize(pdfAt url: URL, maxPages: Int?) async throws -> [LensOCRPage] {
        [try await recognize(image: UIImage())]
    }
}

@Suite("Editor scan integration", .serialized)
@MainActor
struct EditorScanIntegrationTests {
    private struct Fixture {
        let vault: TasksTestVault
        let noteId: String
        let writer: NotesWriter
        let reader: CoreNotesReader
        let model: NoteEditorViewModel
        let field: BlockField
        @MainActor var session: EditorSession { model.session }
    }

    /// A note whose one paragraph holds `text`, open in an editor over the
    /// real core, its block focused with the caret at `caret`.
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
        model.session.model = model
        let block = try #require(try await reader.blocks(id: noteId)?.first)
        let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
        let field = BlockField(block: block, session: model.session, style: style, alignment: .natural)
        field.render()
        model.session.focusChanged(to: field)
        field.textView.selectedRange = NSRange(location: caret ?? (text as NSString).length, length: 0)
        let fix = Fixture(vault: vault, noteId: noteId, writer: writer, reader: reader, model: model, field: field)
        try await reread(fix)
        return fix
    }

    /// The page's blocks re-read from the core, as a sync pass leaves them.
    private func reread(_ fix: Fixture) async throws {
        let read = try #require(try await fix.reader.blocks(id: fix.noteId))
        fix.session.blocks = { read }
    }

    /// Scan text opened from the caret, the way the toolbar opens it.
    private func openScanText(_ fix: Fixture) async throws -> ScanTextTarget {
        fix.session.attach = { _ in }
        fix.session.openAttachment(.scanText)
        await settle(fix.session)
        return try #require(fix.session.scanTextTarget)
    }

    /// `p1`'s row redrawn from the core, as a sync pass redraws a row.
    private func redraw(_ fix: Fixture) async throws {
        let block = try #require(try await fix.reader.blocks(id: fix.noteId)?.first { $0.id == "p1" })
        fix.field.receive(block, generation: fix.session.drawnGeneration())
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

    @Test func one_paragraph_goes_in_at_the_caret_as_one_undo_step() async throws {
        let fix = try await fixture("see  later", caret: 4)
        var opened: EditorAttachmentSource?
        fix.session.attach = { opened = $0 }
        fix.session.openAttachment(.scanText)
        await settle(fix.session)
        #expect(opened == .scanText)
        let target = try #require(fix.session.scanTextTarget)
        #expect(target == ScanTextTarget(blockId: "p1", selection: NSRange(location: 4, length: 0), text: "see  later"))

        fix.session.insertScannedText(["Total 12.50"], at: target)
        await settle(fix.session)

        #expect(try await texts(fix) == ["see Total 12.50 later"])
        #expect(fix.session.history.undoable.count == 1)
        fix.session.undo()
        await settle(fix.session)
        #expect(try await texts(fix) == ["see  later"])
    }

    @Test func a_peer_typing_in_the_block_meanwhile_is_kept() async throws {
        let fix = try await fixture()
        let target = fix.session.scanTarget(committing: fix.field)
        // Another device typed at the block's start after this pane drew it.
        _ = try fix.writer.editBlock(noteId: fix.noteId, edit: .setText(blockId: "p1", text: "PEER see "))

        fix.session.insertScannedText(["Hello"], at: target)
        await settle(fix.session)

        #expect(try await texts(fix) == ["PEER see Hello"])
        fix.session.undo()
        await settle(fix.session)
        #expect(try await texts(fix) == ["PEER see "], "undo takes back the scan, not the peer's typing")
    }

    // MARK: REVIEW-6042: the block changed or went while the scanner was open

    @Test func a_peer_edit_redrawn_while_scanning_keeps_the_caret_place() async throws {
        let fix = try await fixture("Hello world", caret: 6)
        let target = try await openScanText(fix)
        _ = try fix.writer.editBlock(noteId: fix.noteId, edit: .setText(blockId: "p1", text: "Dear Hello world"))
        try await redraw(fix)

        fix.session.insertScannedText(["X"], at: target)
        await settle(fix.session)

        #expect(try await texts(fix) == ["Dear Hello Xworld"])
        #expect(fix.session.history.undoable.count == 1)
        fix.session.undo()
        await settle(fix.session)
        #expect(try await texts(fix) == ["Dear Hello world"], "undo takes back the scan, not the peer's edit")
    }

    @Test func a_selection_is_replaced_where_the_user_chose_it_after_a_peer_edit() async throws {
        let fix = try await fixture("Hello world")
        fix.field.textView.selectedRange = NSRange(location: 6, length: 5)
        let target = try await openScanText(fix)
        _ = try fix.writer.editBlock(noteId: fix.noteId, edit: .setText(blockId: "p1", text: "Dear Hello world"))
        try await redraw(fix)

        fix.session.insertScannedText(["X"], at: target)
        await settle(fix.session)

        #expect(try await texts(fix) == ["Dear Hello X"], "only the selected word is replaced")
    }

    @Test func a_typed_link_drawn_as_a_chip_moves_the_caret_with_it() async throws {
        let fix = try await fixture("see tail")
        let typed = "see [[Bob]] tail"
        fix.field.textView.textStorage.replaceCharacters(
            in: NSRange(location: 0, length: 8), with: NSAttributedString(string: typed)
        )
        fix.field.dirty = true
        fix.field.textView.selectedRange = NSRange(location: 12, length: 0)
        let target = try await openScanText(fix)

        fix.session.insertScannedText(["X"], at: target)
        await settle(fix.session)

        let text = try #require(try await texts(fix).first)
        #expect(text.hasPrefix("see ") && text.hasSuffix(" Xtail"), "the scan lands before `tail`: \(text)")
    }

    /// `p1` then `keep`; `p1` goes while the scanner is open.
    private func deletingTarget() async throws -> (Fixture, ScanTextTarget) {
        let fix = try await fixture("gone")
        _ = try fix.writer.editBlock(
            noteId: fix.noteId,
            edit: .insertBlock(kind: "paragraph", afterBlockId: "p1", text: "keep", newBlockId: "p2")
        )
        try await reread(fix)
        let target = try await openScanText(fix)
        _ = try fix.writer.editBlock(noteId: fix.noteId, edit: .delete(blockId: "p1"))
        try await reread(fix)
        return (fix, target)
    }

    @Test func one_paragraph_for_a_deleted_block_goes_at_the_end() async throws {
        let (fix, target) = try await deletingTarget()

        fix.session.insertScannedText(["One"], at: target)
        await settle(fix.session)

        #expect(try await texts(fix) == ["keep", "One"])
        #expect(fix.model.status == .idle)
        #expect(fix.session.history.undoable.count == 1)
    }

    @Test func several_paragraphs_for_a_deleted_block_go_at_the_end() async throws {
        let (fix, target) = try await deletingTarget()

        fix.session.insertScannedText(["One", "Two"], at: target)
        await settle(fix.session)

        #expect(try await texts(fix) == ["keep", "One", "Two"])
        #expect(fix.model.status == .idle)
        #expect(fix.session.history.undoable.count == 1)
    }

    @Test func several_paragraphs_go_in_as_blocks_after_a_block_with_text() async throws {
        let fix = try await fixture()
        let target = fix.session.scanTarget(committing: fix.field)

        fix.session.insertScannedText(["One", "  ", "Two"], at: target)
        await settle(fix.session)

        #expect(try await texts(fix) == ["see ", "One", "Two"])
        #expect(fix.session.history.undoable.count == 1, "one step for the whole scan")
        fix.session.undo()
        await settle(fix.session)
        #expect(try await texts(fix) == ["see "])
        fix.session.redo()
        await settle(fix.session)
        #expect(try await texts(fix) == ["see ", "One", "Two"])
    }

    @Test func the_first_of_several_fills_an_empty_block() async throws {
        let fix = try await fixture("")
        let target = fix.session.scanTarget(committing: fix.field)

        fix.session.insertScannedText(["One", "Two"], at: target)
        await settle(fix.session)

        #expect(try await texts(fix) == ["One", "Two"])
        fix.session.undo()
        await settle(fix.session)
        #expect(try await texts(fix) == [""])
    }

    @Test func nothing_scanned_writes_nothing() async throws {
        let fix = try await fixture()
        fix.session.insertScannedText(["", " \n"], at: fix.session.scanTarget(committing: fix.field))
        await settle(fix.session)
        #expect(try await texts(fix) == ["see "])
        #expect(fix.session.history.undoable.isEmpty)
    }

    // MARK: Attachments

    /// The note with picture blocks `ids` after `p1`, all of one file, and
    /// a paragraph after them.
    private func withPicture(_ fix: Fixture, ids: [String] = ["img"]) async throws -> URL {
        var last = "p1"
        for id in ids {
            _ = try fix.writer.editBlock(
                noteId: fix.noteId, edit: .insertBlock(kind: "image", afterBlockId: last, text: "", newBlockId: id)
            )
            _ = try fix.writer.editBlock(
                noteId: fix.noteId, edit: .setProp(blockId: id, name: "url", value: "attachments/receipt.png")
            )
            last = id
        }
        _ = try fix.writer.editBlock(
            noteId: fix.noteId,
            edit: .insertBlock(kind: "paragraph", afterBlockId: last, text: "after", newBlockId: "p2")
        )
        try await reread(fix)
        fix.session.focusChanged(to: nil)
        let file = URL.temporaryDirectory.appending(path: "scan-\(UUID().uuidString).png")
        let png = UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4)).pngData { context in
            UIColor.white.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 4, height: 4))
        }
        try png.write(to: file)
        return file
    }

    @Test func extracted_text_goes_in_below_the_attachment() async throws {
        let fix = try await fixture()
        let file = try await withPicture(fix)
        let ocr = FixedOCR(text: "Line one\n\nLine two")
        let extraction = AttachmentTextExtraction(session: fix.session, recognizer: ocr)

        await extraction.extractBelow(file, attachmentId: "att", blockId: "img")
        await settle(fix.session)

        #expect(try await texts(fix) == ["see ", "", "Line one", "Line two", "after"])
        #expect(extraction.phases["att"] == nil)
        #expect(fix.session.history.undoable.count == 1)
    }

    @Test func an_attachment_with_no_text_says_so_and_writes_nothing() async throws {
        let fix = try await fixture()
        let file = try await withPicture(fix)
        let blank = FixedOCR(text: "  ")
        let extraction = AttachmentTextExtraction(session: fix.session, recognizer: blank)

        await extraction.extractBelow(file, attachmentId: "att", blockId: "img")
        await settle(fix.session)

        #expect(extraction.phases["att"] == .noText)
        #expect(try await texts(fix) == ["see ", "", "after"])
        #expect(fix.session.history.undoable.isEmpty)
    }

    @Test func text_goes_below_the_pressed_one_of_two_pictures_of_one_file() async throws {
        let fix = try await fixture()
        let file = try await withPicture(fix, ids: ["img1", "img2"])
        let extraction = AttachmentTextExtraction(session: fix.session, recognizer: FixedOCR(text: "Total"))

        await extraction.extractBelow(file, attachmentId: "att", blockId: "img2")
        await settle(fix.session)

        let blocks = try #require(try await fix.reader.blocks(id: fix.noteId))
        #expect(blocks.map { BlockText.shown($0.inline) } == ["see ", "", "", "Total", "after"])
        #expect(blocks.map(\.id).prefix(3) == ["p1", "img1", "img2"], "after img2, not img1")
    }

    @Test func a_picture_deleted_while_reading_says_so_and_writes_nothing() async throws {
        let fix = try await fixture()
        let file = try await withPicture(fix)
        _ = try fix.writer.editBlock(noteId: fix.noteId, edit: .delete(blockId: "img"))
        try await reread(fix)
        let extraction = AttachmentTextExtraction(session: fix.session, recognizer: FixedOCR(text: "Total"))

        await extraction.extractBelow(file, attachmentId: "att", blockId: "img")
        await settle(fix.session)

        #expect(extraction.phases["att"] == .blockGone)
        #expect(try await texts(fix) == ["see ", "after"])
        #expect(fix.session.history.undoable.isEmpty)
    }

    // MARK: The caret's edit menu

    @Test func the_caret_menu_adds_scan_text_unless_autofill_offers_it() {
        let scan = UIAction(title: "Scan Text") { _ in }
        let paste = UIAction(title: "Paste") { _ in }

        #expect(FormatEditMenu.caretMenu(suggested: [paste], scanText: nil) == nil, "no camera: the system's menu")
        #expect(FormatEditMenu.caretMenu(suggested: [paste], scanText: scan)?.children.last === scan)
        let autoFill = UIMenu(identifier: .autoFill, children: [scan])
        #expect(FormatEditMenu.caretMenu(suggested: [paste, autoFill], scanText: scan) == nil)
    }
}
