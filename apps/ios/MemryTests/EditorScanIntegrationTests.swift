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
        return Fixture(vault: vault, noteId: noteId, writer: writer, reader: reader, model: model, field: field)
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
        #expect(target == ScanTextTarget(blockId: "p1", selection: NSRange(location: 4, length: 0)))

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
        let target = ScanTextTarget(caretOf: fix.field)
        // Another device typed at the block's start after this pane drew it.
        _ = try fix.writer.editBlock(noteId: fix.noteId, edit: .setText(blockId: "p1", text: "PEER see "))

        fix.session.insertScannedText(["Hello"], at: target)
        await settle(fix.session)

        #expect(try await texts(fix) == ["PEER see Hello"])
        fix.session.undo()
        await settle(fix.session)
        #expect(try await texts(fix) == ["PEER see "], "undo takes back the scan, not the peer's typing")
    }

    @Test func several_paragraphs_go_in_as_blocks_after_a_block_with_text() async throws {
        let fix = try await fixture()
        let target = ScanTextTarget(caretOf: fix.field)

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
        let target = ScanTextTarget(caretOf: fix.field)

        fix.session.insertScannedText(["One", "Two"], at: target)
        await settle(fix.session)

        #expect(try await texts(fix) == ["One", "Two"])
        fix.session.undo()
        await settle(fix.session)
        #expect(try await texts(fix) == [""])
    }

    @Test func nothing_scanned_writes_nothing() async throws {
        let fix = try await fixture()
        fix.session.insertScannedText(["", " \n"], at: ScanTextTarget(caretOf: fix.field))
        await settle(fix.session)
        #expect(try await texts(fix) == ["see "])
        #expect(fix.session.history.undoable.isEmpty)
    }

    // MARK: Attachments

    /// The note with a picture block after `p1` and a paragraph after it.
    private func withPicture(_ fix: Fixture) async throws -> (url: String, file: URL) {
        let url = "attachments/\(fix.noteId)/receipt.png"
        _ = try fix.writer.editBlock(
            noteId: fix.noteId, edit: .insertBlock(kind: "image", afterBlockId: "p1", text: "", newBlockId: "img")
        )
        _ = try fix.writer.editBlock(noteId: fix.noteId, edit: .setProp(blockId: "img", name: "url", value: url))
        _ = try fix.writer.editBlock(
            noteId: fix.noteId,
            edit: .insertBlock(kind: "paragraph", afterBlockId: "img", text: "after", newBlockId: "p2")
        )
        let read = try #require(try await fix.reader.blocks(id: fix.noteId))
        fix.session.blocks = { read }
        fix.session.focusChanged(to: nil)
        let file = URL.temporaryDirectory.appending(path: "scan-\(UUID().uuidString).png")
        let png = UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4)).pngData { context in
            UIColor.white.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 4, height: 4))
        }
        try png.write(to: file)
        return (url, file)
    }

    @Test func extracted_text_goes_in_below_the_attachment() async throws {
        let fix = try await fixture()
        let (url, file) = try await withPicture(fix)
        let ocr = FixedOCR(text: "Line one\n\nLine two")
        let extraction = AttachmentTextExtraction(session: fix.session, recognizer: ocr)

        await extraction.extractBelow(file, attachmentId: "att", blockURL: url)
        await settle(fix.session)

        #expect(try await texts(fix) == ["see ", "", "Line one", "Line two", "after"])
        #expect(extraction.phases["att"] == nil)
        #expect(fix.session.history.undoable.count == 1)
    }

    @Test func an_attachment_with_no_text_says_so_and_writes_nothing() async throws {
        let fix = try await fixture()
        let (url, file) = try await withPicture(fix)
        let blank = FixedOCR(text: "  ")
        let extraction = AttachmentTextExtraction(session: fix.session, recognizer: blank)

        await extraction.extractBelow(file, attachmentId: "att", blockURL: url)
        await settle(fix.session)

        #expect(extraction.phases["att"] == .noText)
        #expect(try await texts(fix) == ["see ", "", "after"])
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
