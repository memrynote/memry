import Foundation
import MemryCore
import PDFKit
import Testing
import UIKit

@testable import Memry

// #5980 end to end, nothing faked above the network: a scratch vault's real
// `Search`, real Vision, and a real Lens searchable PDF. A note gets the PDF as
// an attachment through the core's upload path (kept on disk for a later pass
// when the upload cannot go out), a second note gets a PDF of one picture with
// no text layer, and an inbox capture gets a photo. The words in them exist
// nowhere else, so finding the notes and the capture by them proves the
// indexer read the files into `index.db` and the FTS rows.

@MainActor
@Suite("#5980 attachment text reaches search through the real core", .serialized)
struct AttachmentOCRIntegrationTests {
    private static func renderText(_ lines: [String]) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let size = CGSize(width: 1400, height: 700)
        return UIGraphicsImageRenderer(size: size, format: format).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(origin: .zero, size: size))
            let attributes: [NSAttributedString.Key: Any] = [
                .font: UIFont.systemFont(ofSize: 96, weight: .bold), .foregroundColor: UIColor.black
            ]
            for (index, line) in lines.enumerated() {
                (line as NSString).draw(at: CGPoint(x: 60, y: 80 + CGFloat(index) * 160), withAttributes: attributes)
            }
        }
    }

    /// One page that is only a picture of text: no text layer, so the indexer
    /// rasterizes it and runs Vision.
    private static func imageOnlyPDF(_ image: UIImage) -> Data {
        let bounds = CGRect(origin: .zero, size: image.size)
        return UIGraphicsPDFRenderer(bounds: bounds).pdfData { context in
            context.beginPage()
            image.draw(in: bounds)
        }
    }

    private static func session() throws -> AuthSession {
        let configuration = URLSessionTransport.defaultConfiguration()
        configuration.protocolClasses = [NoRequestURLProtocol.self]
        return try AuthComposition.makeSession(
            environment: .staging,
            device: AuthComposition.device(appVersion: "0.1.0+t5980"),
            emitter: CoreEvents().emitter,
            transportConfiguration: configuration,
            keychainItems: RecordingKeychainItems()
        )
    }

    @Test func aWordOnlyInAScanFindsItsNoteAndAWordOnlyInAPhotoFindsItsCapture() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("ocr-e2e-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let vault = try Vault.open(vaultId: "vault-ocr-e2e", directory: directory.path)

        // A Lens scan: real Vision reads the page, the builder lays the text
        // under the image.
        let page = Self.renderText(["PELICAN HARBOR", "INVOICE"])
        let ocr = try await VisionLensOCR().recognize(image: page)
        #expect(ocr.fullText.localizedCaseInsensitiveContains("pelican"))
        let pdf = try #require(SearchablePDFBuilder.build(pages: [page], ocrPages: [ocr]))

        let writer = try vault.notesWriter(store: TaskTestKeychain())
        let noteId = try writer.create(title: "Quarterly paperwork", folderPath: nil)
        let sync = vault.sync(session: try Self.session())
        _ = try await sync.uploadAttachment(
            noteId: noteId, filename: "scan.pdf", mimeType: "application/pdf", bytes: pdf
        )
        let rasterNoteId = try writer.create(title: "Old fax", folderPath: nil)
        let rasterPDF = Self.imageOnlyPDF(Self.renderText(["OSPREY CANYON"]))
        #expect(PDFDocument(data: rasterPDF)?.string?.isEmpty ?? true)
        _ = try await sync.uploadAttachment(
            noteId: rasterNoteId, filename: "fax.pdf", mimeType: "application/pdf", bytes: rasterPDF
        )

        // A photo captured to the inbox, read by Vision inside the indexer.
        let inbox = InboxStore(
            core: try vault.inbox(store: TaskTestKeychain()), vaultId: "vault-ocr-e2e", vaultDirectory: directory,
            filler: nil, transcription: .scripted
        )
        let photo = try #require(Self.renderText(["WALRUS LANTERN"]).pngData())
        guard case .captured = await inbox.captureFile(data: photo, filename: "whiteboard.png", mimeType: "image/png"),
              let captureId = inbox.items.first?.id
        else { throw CaptureFailed() }

        let search = try CoreVaultSearch(vault: vault, executor: CoreExecutor(label: "ocr-e2e"))
        try await search.reindex()
        #expect(try await search.search(query: "pelican", filter: nil, limit: 10).notes.isEmpty)
        #expect(try await search.search(query: "osprey", filter: nil, limit: 10).notes.isEmpty)

        let index = VaultSearchIndex(search: search)
        let indexer = AttachmentOCRIndexer(
            pass: AttachmentOCRPass(store: search, recognizer: VisionLensOCR(priority: .utility), appVersion: "e2e"),
            debounce: .zero
        ) { index.attachmentTextLanded() }
        indexer.schedule()
        await indexer.settle()

        let notes = try await search.search(query: "pelican", filter: nil, limit: 10).notes
        let note = try #require(notes.first { $0.id == noteId })
        #expect(note.snippet.contains { $0.highlighted && $0.text.localizedCaseInsensitiveContains("pelican") })
        // Read only by rasterizing the page and running Vision on it.
        let rasterNotes = try await search.search(query: "osprey", filter: nil, limit: 10).notes
        #expect(rasterNotes.contains { $0.id == rasterNoteId })
        let captures = try await search.search(query: "walrus", filter: nil, limit: 10).inbox
        #expect(captures.contains { $0.id == captureId })
        #expect(index.completed > 0)
        #expect(index.reindexed == 0)

        // The scan's job finished with its one page.
        let scan = try await search.indexableAttachments().first { $0.owner == .note(id: noteId) }
        let source = try #require(scan?.source)
        let job = try #require(try await search.job(owner: .note(id: noteId), source: source))
        #expect(job.status == .done)
        #expect(job.pageCount == 1)
    }

    private struct CaptureFailed: Error {}
}
