//
//  EditorPasteImageTests.swift
//  #7196. Pictures on the pasteboard, pasted into a block through the text
//  view's own paste, go through the pickers' upload into an image block
//  each, after the caret's block, on the real core.
//

import Foundation
import MemryCore
import Synchronization
import Testing
import UIKit
import UniformTypeIdentifiers

@testable import Memry

/// The attachment upload, answered without a server.
private final class PasteUploader: VaultFilling, @unchecked Sendable {
    private let uploads = Mutex<[String]>([])
    var uploaded: [String] { uploads.withLock { $0 } }

    func isFirstSyncComplete() async throws -> Bool { true }
    func firstSync(
        progress: @escaping @MainActor @Sendable (SyncProgress) -> Void
    ) async throws -> FirstSyncSummary { .none }
    func pullNoteBody(noteId: String) async throws -> BodyFetchSummary {
        BodyFetchSummary(updates: 0, baselines: 0, stopped: false)
    }
    func uploadAttachment(noteId: String, filename: String, mimeType: String, bytes: Data) async throws -> String {
        uploads.withLock { $0.append("\(filename)|\(mimeType)") }
        return "att-\(filename)"
    }
    func detachAttachment(noteId: String, attachmentId: String) async throws {}
}

// Inside the markdown paste suite, which is serialized, because both write
// the one general pasteboard the text view's paste reads.
extension EditorPasteMarkdownTests {
    @Suite("Pasted pictures become image blocks")
    @MainActor
    struct Pictures {
        private struct Fixture {
            let vault: TasksTestVault
            let noteId: String
            let reader: CoreNotesReader
            let model: NoteEditorViewModel
            let field: BlockField
            let attachmentTask: () -> Task<Void, Never>?
        }

        /// A note of one block, `see`, drawn with the caret at its end. With
        /// `uploads`, the page's wiring (`NotePageContent`).
        private func fixture(uploads: PasteUploader?) async throws -> Fixture {
            let vault = try TasksTestVault()
            let writer = try vault.vault.notesWriter(store: TaskTestKeychain())
            let noteId = try writer.create(title: "Paste Picture", folderPath: nil)
            _ = try writer.editBlock(
                noteId: noteId,
                edit: .insertBlock(
                    kind: "paragraph", afterBlockId: nil, text: "see", newBlockId: UUID().uuidString.lowercased()
                )
            )
            let editor = CoreBlockEditor(vault: vault.vault, store: TaskTestKeychain(), executor: .shared)
            let model = NoteEditorViewModel(noteId: noteId, editor: editor)
            model.session.model = model
            let reader = CoreNotesReader(vault: vault.vault, executor: .shared)
            let block = try #require(try await reader.blocks(id: noteId)?.first)
            var attachmentTask: Task<Void, Never>?
            if let uploads {
                let composer = NoteAttachmentComposer(noteId: noteId, filler: uploads)
                model.session.attachDropped = { [weak session = model.session] providers, after in
                    guard let session else { return }
                    attachmentTask = Task { await composer.attachDropped(providers, in: session, after: after) }
                }
            }
            let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
            let field = BlockField(block: block, session: model.session, style: style, alignment: .natural)
            field.render()
            field.textView.selectedRange = NSRange(location: 3, length: 0)
            return Fixture(
                vault: vault, noteId: noteId, reader: reader, model: model, field: field,
                attachmentTask: { attachmentTask }
            )
        }

        private static func png(_ color: UIColor) -> Data {
            UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4)).pngData { context in
                color.setFill()
                context.fill(CGRect(x: 0, y: 0, width: 4, height: 4))
            }
        }

        /// The pasteboard as a copied screenshot leaves it: PNG bytes, no name.
        private static func copy(_ pictures: [Data]) {
            UIPasteboard.general.items = pictures.map { [UTType.png.identifier: $0] }
        }

        private func blocksAfterPaste(_ sample: Fixture) async throws -> [Block] {
            let attachment = try #require(sample.attachmentTask(), "Paste started the attachment upload")
            await attachment.value
            await sample.model.session.tail?.value
            return try #require(try await sample.reader.blocks(id: sample.noteId))
        }

        @Test(.timeLimit(.minutes(1)))
        func a_copied_screenshot_pastes_as_an_image_block_after_the_caret() async throws {
            let uploads = PasteUploader()
            let sample = try await fixture(uploads: uploads)
            Self.copy([Self.png(.red)])

            #expect(
                sample.field.textView.canPerformAction(#selector(UIResponder.paste(_:)), withSender: nil),
                "Paste is offered"
            )
            sample.field.textView.paste(nil)

            let blocks = try await blocksAfterPaste(sample)
            #expect(blocks.map(\.kind) == ["paragraph", "image"])
            #expect(BlockText.shown(blocks[0].inline) == "see", "the text is left as it was")
            let uploaded = try #require(uploads.uploaded.first)
            let filename = String(uploaded.split(separator: "|")[0])
            #expect(
                filename.contains("photo-") && uploaded.hasSuffix(".png|image/png"),
                "named as the photo picker names it"
            )
            let url = blocks[1].props.first { $0.name == "url" }?.value
            #expect(url == AttachmentBlock.url(noteId: sample.noteId, filename: filename))
        }

        @Test(.timeLimit(.minutes(1))) func several_pictures_paste_as_several_blocks_in_order() async throws {
            let uploads = PasteUploader()
            let sample = try await fixture(uploads: uploads)
            Self.copy([Self.png(.red), Self.png(.blue), Self.png(.green)])

            sample.field.textView.paste(nil)

            let blocks = try await blocksAfterPaste(sample)
            #expect(blocks.map(\.kind) == ["paragraph", "image", "image", "image"])
            let urls = blocks.dropFirst().compactMap { block in block.props.first { $0.name == "url" }?.value }
            #expect(uploads.uploaded.count == 3)
            let stored = uploads.uploaded.map {
                AttachmentBlock.url(noteId: sample.noteId, filename: String($0.split(separator: "|")[0]))
            }
            #expect(urls == stored, "in the pasteboard's order")
        }

        /// No sync session: no upload to send a picture to, so the text view's
        /// own paste stands, as before.
        @Test(.timeLimit(.minutes(1))) func a_vault_without_uploads_keeps_the_text_views_paste() async throws {
            let sample = try await fixture(uploads: nil)
            Self.copy([Self.png(.red)])

            #expect(!sample.field.textView.canPerformAction(#selector(UIResponder.paste(_:)), withSender: nil))
            sample.field.textView.paste(nil)
            sample.model.session.enqueue {}
            await sample.model.session.tail?.value

            #expect(try await sample.reader.blocks(id: sample.noteId)?.map(\.kind) == ["paragraph"])
        }
    }
}
