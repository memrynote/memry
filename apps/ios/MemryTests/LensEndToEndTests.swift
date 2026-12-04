import Foundation
import MemryCore
import PDFKit
import Testing
import UIKit

@testable import Memry

// Lens step 09 (#5982). The whole Lens path offline, nothing faked above the
// network: a rendered page of text goes through `LensViewModel` with real
// Vision, the real `SearchablePDFBuilder` and `LensSavePipeline.live` into a
// scratch vault's real core, then the real `AttachmentOCRIndexer` and
// `VaultSearchIndex` make it searchable. Each scan carries a word that exists
// nowhere else in the vault, so finding the target by it proves the text came
// out of the page.

@MainActor
@Suite("#5982 Lens end to end on the real core", .serialized, .timeLimit(.minutes(1)))
struct LensEndToEndTests {
    private static let today = "2099-07-21"

    /// A scratch vault with every writer the shell gives Lens.
    @MainActor
    private struct World {
        let directory: URL
        let vault: Vault
        let notes: CoreNotesWriter
        let editor: CoreBlockEditor
        let reader: CoreNotesReader
        let filler: CoreVaultFiller
        let journal: JournalStore
        let inbox: InboxStore
        let search: CoreVaultSearch
        let index: VaultSearchIndex
        let indexer: AttachmentOCRIndexer

        init() throws {
            directory = FileManager.default.temporaryDirectory.appendingPathComponent("lens-e2e-\(UUID().uuidString)")
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            vault = try Vault.open(vaultId: "vault-lens-e2e", directory: directory.path)
            let executor = CoreExecutor(label: "lens-e2e")
            notes = CoreNotesWriter(vault: vault, store: TaskTestKeychain(), executor: executor)
            editor = CoreBlockEditor(vault: vault, store: TaskTestKeychain(), executor: executor)
            reader = CoreNotesReader(vault: vault, executor: executor)
            filler = CoreVaultFiller(
                sync: vault.sync(session: try LensEndToEndTests.offlineSession()),
                executor: executor, vaultId: "vault-lens-e2e", vaultName: "Lens e2e"
            )
            journal = JournalStore(
                core: try vault.journal(store: TaskTestKeychain()),
                clock: JournalClock(pinned: LensEndToEndTests.today),
                vaultId: "vault-lens-e2e", executor: executor
            )
            inbox = InboxStore(
                core: try vault.inbox(store: TaskTestKeychain()), vaultId: "vault-lens-e2e",
                vaultDirectory: directory, filler: filler, transcription: .scripted
            )
            search = try CoreVaultSearch(vault: vault, executor: executor)
            let index = VaultSearchIndex(search: search, debounce: .zero)
            self.index = index
            indexer = AttachmentOCRIndexer(
                pass: AttachmentOCRPass(
                    store: search, recognizer: VisionLensOCR(priority: .utility), appVersion: "e2e"
                ),
                debounce: .zero
            ) { index.attachmentTextLanded() }
        }

        func dependencies(
            session: EditorSession? = nil, composer: NoteAttachmentComposer? = nil
        ) -> LensLiveDependencies {
            LensLiveDependencies(
                session: session, composer: composer, writer: notes, editor: editor, filler: filler,
                journalStore: journal, inboxStore: inbox, requestSync: {}, searchIndex: index
            )
        }

        /// The reindex the save scheduled, then one attachment text pass.
        func indexAttachments() async {
            await index.settle()
            indexer.schedule()
            await indexer.settle()
        }

        func texts(_ id: String) async throws -> [String] {
            try #require(try await reader.blocks(id: id)).map { BlockText.shown($0.inline) }
        }

        func remove() { try? FileManager.default.removeItem(at: directory) }
    }

    private static func offlineSession() throws -> AuthSession {
        let configuration = URLSessionTransport.defaultConfiguration()
        configuration.protocolClasses = [NoRequestURLProtocol.self]
        return try AuthComposition.makeSession(
            environment: .staging,
            device: AuthComposition.device(appVersion: "0.1.0+t5982"),
            emitter: CoreEvents().emitter,
            transportConfiguration: configuration,
            keychainItems: RecordingKeychainItems()
        )
    }

    /// A photographed page: black bold lines on white, one line per entry.
    private static func page(_ lines: [String]) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let size = CGSize(width: 1600, height: 260 + CGFloat(lines.count) * 200)
        return UIGraphicsImageRenderer(size: size, format: format).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(origin: .zero, size: size))
            let attributes: [NSAttributedString.Key: Any] = [
                .font: UIFont.systemFont(ofSize: 96, weight: .bold), .foregroundColor: UIColor.black
            ]
            for (index, line) in lines.enumerated() {
                (line as NSString).draw(at: CGPoint(x: 80, y: 100 + CGFloat(index) * 200), withAttributes: attributes)
            }
        }
    }

    /// Opens Lens on `pages` the way a scan lands them, waits for Vision, and
    /// saves in `mode`.
    private func scan(
        _ pages: [UIImage], source: LensCaptureSource = .documentScan, mode: LensOutputMode? = nil,
        to destination: LensDestination, currentNote: (id: String, title: String)? = nil,
        dependencies: LensLiveDependencies
    ) async throws -> (LensViewModel, LensReceipt) {
        let request = LensLaunchRequest(
            initialSource: source, defaultDestination: destination, currentNote: currentNote
        )
        let model = LensViewModel(request: request, pipeline: .live(dependencies))
        model.appendPages(pages, from: source)
        let deadline = ContinuousClock.now + .seconds(30)
        while model.ocrState.isRunning {
            guard ContinuousClock.now < deadline else {
                Issue.record("Vision did not finish in 30 s")
                throw LensFlowFailed()
            }
            try await Task.sleep(for: .milliseconds(20))
        }
        guard case .ready = model.ocrState else {
            Issue.record("Vision did not finish: \(model.ocrState)")
            throw LensFlowFailed()
        }
        if let mode { model.outputMode = mode }
        guard let receipt = await model.save() else {
            Issue.record("the save failed: \(model.saveState)")
            throw LensFlowFailed()
        }
        return (model, receipt)
    }

    private func hits(_ world: World, _ query: String) async throws -> SearchGroups {
        try await world.search.search(query: query, filter: nil, limit: 20)
    }

    // MARK: Flows

    @Test func a_searchable_pdf_saved_to_a_new_note_is_found_offline_by_a_word_only_in_the_scan() async throws {
        let world = try World()
        defer { world.remove() }

        let (_, receipt) = try await scan(
            [Self.page(["INVOICE ALPHA 9472", "Pelican Harbor"])],
            to: .newNote(title: "Lens e2e paperwork", folderPath: ""),
            dependencies: world.dependencies()
        )
        #expect(receipt.destination.kind == .newNote)
        let noteId = receipt.targetId

        // The body holds only the PDF: nothing but its text layer names it.
        let blocks = try #require(try await world.reader.blocks(id: noteId))
        let file = try #require(blocks.first { $0.kind == "file" })
        #expect(file.props.first { $0.name == "mimeType" }?.value == "application/pdf")
        #expect(file.props.first { $0.name == "name" }?.value == "Lens e2e paperwork.pdf")
        let url = try #require(file.props.first { $0.name == "url" }?.value)
        #expect(url.wholeMatch(of: /attachments\/[^\/]+\/[0-9a-z]{6}-Lens-e2e-paperwork\.pdf/) != nil)
        await world.index.settle()
        #expect(try await hits(world, "9472").notes.isEmpty)

        await world.indexAttachments()

        let found = try #require(try await hits(world, "9472").notes.first { $0.id == noteId })
        #expect(found.snippet.contains { $0.highlighted && $0.text.contains("9472") })
        let stored = try await world.search.indexableAttachments().first { $0.owner == .note(id: noteId) }
        let path = try #require(stored?.localPath)
        let pdf = try #require(PDFDocument(url: URL(filePath: path)))
        #expect(pdf.pageCount == 1)
        #expect(try #require(pdf.string).localizedCaseInsensitiveContains("pelican"), "the text layer survived")
    }

    @Test func text_only_to_journal_today_lands_on_the_day_addressed_by_date() async throws {
        let world = try World()
        defer { world.remove() }

        let (_, receipt) = try await scan(
            [Self.page(["Osprey Canyon trail", "", "Walrus lantern"])],
            mode: .ocrText, to: .journal(date: Self.today), dependencies: world.dependencies()
        )
        #expect(receipt.targetId == Self.today)
        let core = try world.vault.journal(store: TaskTestKeychain())
        let dayId = try #require(try core.entryId(date: Self.today))
        let blocks = try #require(try await world.reader.blocks(id: dayId))
        #expect(blocks.allSatisfy { $0.kind == "paragraph" }, "text only: no attachment block")
        let text = blocks.map { BlockText.shown($0.inline) }.joined(separator: "\n")
        #expect(text.localizedCaseInsensitiveContains("osprey"))
        #expect(text.localizedCaseInsensitiveContains("walrus"))
        #expect(!blocks.contains { BlockText.shown($0.inline).isEmpty }, "the seed paragraph was removed")

        await world.index.settle()
        #expect(try await hits(world, "osprey").journals.contains { $0.journalDate == Self.today })
    }

    @Test func document_and_text_to_the_open_note_goes_in_order_and_undoes_cleanly() async throws {
        let world = try World()
        defer { world.remove() }
        let writer = try world.vault.notesWriter(store: TaskTestKeychain())
        let noteId = try writer.create(title: "Field notes", folderPath: nil)
        _ = try writer.editBlock(
            noteId: noteId, edit: .insertBlock(kind: "paragraph", afterBlockId: nil, text: "Before", newBlockId: "p1")
        )
        let model = NoteEditorViewModel(noteId: noteId, editor: world.editor)
        model.session.model = model
        let composer = NoteAttachmentComposer(noteId: noteId, filler: world.filler)

        let (_, receipt) = try await scan(
            [Self.page(["Heron Bridge receipt", "", "Total 12.50"])],
            mode: .documentAndText, to: .currentNote(id: noteId, title: "Field notes"),
            currentNote: (noteId, "Field notes"),
            dependencies: world.dependencies(session: model.session, composer: composer)
        )
        #expect(receipt.destination.kind == .currentNote)
        await settle(model.session)

        let blocks = try #require(try await world.reader.blocks(id: noteId))
        let fileIndex = try #require(blocks.firstIndex { $0.kind == "file" })
        let after = blocks[(fileIndex + 1)...].map { BlockText.shown($0.inline) }.joined(separator: "\n")
        #expect(blocks.filter { $0.kind == "file" }.count == 1)
        #expect(after.localizedCaseInsensitiveContains("heron"), "OCR text follows the scan")
        #expect(after.localizedCaseInsensitiveContains("12.50"))
        #expect(try await world.texts(noteId).contains("Before"))

        while model.session.history.canUndo {
            model.session.undo()
            await settle(model.session)
        }
        #expect(try await world.texts(noteId) == ["Before"], "undo took back the scan and every paragraph")
    }

    @Test func an_image_saved_to_inbox_is_found_offline_by_its_text() async throws {
        let world = try World()
        defer { world.remove() }

        let (model, receipt) = try await scan(
            [Self.page(["Kestrel Orchard", "whiteboard"])], source: .cameraPhoto, to: .inbox,
            dependencies: world.dependencies()
        )
        #expect(model.outputMode == .images, "a photo defaults to Images")
        #expect(receipt.destination == .inbox)
        await world.index.settle()
        #expect(try await hits(world, "kestrel").inbox.isEmpty)

        await world.indexAttachments()

        #expect(try await hits(world, "kestrel").inbox.contains { $0.id == receipt.targetId })
    }

    @Test func extract_text_below_an_attached_picture_puts_its_paragraphs_under_it() async throws {
        let world = try World()
        defer { world.remove() }
        let writer = try world.vault.notesWriter(store: TaskTestKeychain())
        let noteId = try writer.create(title: "Whiteboard", folderPath: nil)
        _ = try writer.editBlock(
            noteId: noteId, edit: .insertBlock(kind: "paragraph", afterBlockId: nil, text: "Top", newBlockId: "p1")
        )
        let png = try #require(Self.page(["Marmot Ridge plan"]).pngData())
        let filename = "board.png"
        let attachmentId = try await world.filler.uploadAttachment(
            noteId: noteId, filename: filename, mimeType: "image/png", bytes: png
        )
        let block = AttachmentBlock.make(
            noteId: noteId, filename: filename, name: filename, mimeType: "image/png", size: png.count
        )
        _ = try writer.editBlock(
            noteId: noteId, edit: .insertBlock(kind: block.kind, afterBlockId: "p1", text: "", newBlockId: "img")
        )
        for prop in block.props {
            _ = try writer.editBlock(noteId: noteId, edit: .setProp(blockId: "img", name: prop.name, value: prop.value))
        }
        _ = try writer.editBlock(
            noteId: noteId, edit: .insertBlock(kind: "paragraph", afterBlockId: "img", text: "End", newBlockId: "p2")
        )
        let stored = try await world.search.indexableAttachments().first { $0.owner == .note(id: noteId) }
        let path = try #require(stored?.localPath)
        let file = URL(filePath: path)

        let model = NoteEditorViewModel(noteId: noteId, editor: world.editor)
        model.session.model = model
        let read = try #require(try await world.reader.blocks(id: noteId))
        model.session.blocks = { read }
        let extraction = AttachmentTextExtraction(session: model.session, recognizer: VisionLensOCR())
        await extraction.extractBelow(file, attachmentId: attachmentId, blockId: "img")
        await settle(model.session)

        #expect(extraction.phases[attachmentId] == nil)
        let blocks = try #require(try await world.reader.blocks(id: noteId))
        #expect(blocks.map(\.id).prefix(2) == ["p1", "img"])
        #expect(BlockText.shown(blocks[2].inline).localizedCaseInsensitiveContains("marmot"), "text right below")
        #expect(blocks.last?.id == "p2")
    }

    /// Every queued editor write landed, including ones a write queued.
    private func settle(_ session: EditorSession) async {
        var last: Task<Void, Never>?
        while let tail = session.tail, tail != last {
            last = tail
            await tail.value
        }
    }

    private struct LensFlowFailed: Error {}
}
