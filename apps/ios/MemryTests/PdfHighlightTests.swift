import CryptoKit
import Foundation
import MemryCore
import PDFKit
import SwiftUI
import Testing
import UIKit

@testable import Memry

// End-to-end tests over the real `Vault`, `CorePdfHighlightsStore`,
// `CoreBlockEditor`, `PDFDocument`, and `AppLink` for #8044.

@Suite("PDF Highlights")
struct PdfHighlightTests {
    // MARK: - Helpers

    private struct ScratchVault {
        let directory: URL
        let vault: Vault
        let keychain: TaskTestKeychain
        let executor: CoreExecutor
        let highlights: CorePdfHighlightsStore
        let reader: CoreNotesReader
        let writer: CoreNotesWriter
        let editor: CoreBlockEditor

        init() throws {
            directory = FileManager.default.temporaryDirectory
                .appendingPathComponent("memry-pdf-hl-\(UUID().uuidString)")
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            vault = try Vault.open(vaultId: "vault-pdf-hl-test", directory: directory.path)
            keychain = TaskTestKeychain()
            executor = CoreExecutor()
            highlights = CorePdfHighlightsStore(vault: vault, store: keychain, executor: executor)
            reader = CoreNotesReader(vault: vault, executor: executor)
            writer = CoreNotesWriter(vault: vault, store: keychain, executor: executor)
            editor = CoreBlockEditor(vault: vault, store: keychain, executor: executor)
        }
    }

    /// Generates a real 2-page PDF file on disk using CoreGraphics/UIKit so
    /// PDFKit extracts text, bounds, selections, and renders pages without mocks.
    static func makeSamplePDF(in directory: URL) throws -> URL {
        let url = directory.appendingPathComponent("forest-ecology.pdf")
        let pageRect = CGRect(x: 0, y: 0, width: 612, height: 792)
        let renderer = UIGraphicsPDFRenderer(bounds: pageRect)
        let data = renderer.pdfData { ctx in
            let titleAttrs: [NSAttributedString.Key: Any] = [
                .font: UIFont.systemFont(ofSize: 20, weight: .semibold),
                .foregroundColor: UIColor.black,
            ]
            let bodyAttrs: [NSAttributedString.Key: Any] = [
                .font: UIFont.systemFont(ofSize: 14),
                .foregroundColor: UIColor.black,
            ]

            ctx.beginPage()
            "3.1 Canopy survey".draw(at: CGPoint(x: 56, y: 72), withAttributes: titleAttrs)
            "We paired each gap with a nearby closed-canopy plot."
                .draw(in: CGRect(x: 56, y: 120, width: 500, height: 80), withAttributes: bodyAttrs)

            ctx.beginPage()
            "3.2 Light at the gap edge".draw(at: CGPoint(x: 56, y: 72), withAttributes: titleAttrs)
            """
            We censused 480 seedlings across twelve gaps after the dry season.
            Survival peaked at the gap edge, not at the center.
            The strongest response occurred near the sheltered eastern boundary.
            """
            .draw(in: CGRect(x: 56, y: 120, width: 500, height: 160), withAttributes: bodyAttrs)
        }
        try data.write(to: url, options: .atomic)
        return url
    }

    private static func sha256Hex(of url: URL) throws -> String {
        let data = try Data(contentsOf: url)
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    // MARK: - Geometry & Cross-Engine Normalization

    @Test(
        "normalize and denormalize round-trip across all PDF page rotations and CropBox origins",
        arguments: [0, 90, 180, 270]
    )
    func geometry_round_trip(rotation: Int) {
        let cropBox = CGRect(x: 18, y: 24, width: 600, height: 800)
        let original = CGRect(x: 120, y: 540, width: 240, height: 36)

        let normalized = PdfAnchorBridge.normalize(
            rect: original,
            cropBox: cropBox,
            rotationDegrees: rotation
        )
        #expect(normalized.x >= 0 && normalized.x <= 1)
        #expect(normalized.y >= 0 && normalized.y <= 1)
        #expect(normalized.width > 0 && normalized.height > 0)

        let restored = PdfAnchorBridge.denormalize(
            rect: normalized,
            cropBox: cropBox,
            rotationDegrees: rotation
        )
        #expect(abs(restored.minX - original.minX) < 0.01)
        #expect(abs(restored.minY - original.minY) < 0.01)
        #expect(abs(restored.width - original.width) < 0.01)
        #expect(abs(restored.height - original.height) < 0.01)
    }

    // MARK: - PDFKit Selection, Anchor Resolution & Zero Byte Mutation

    @Test("PDFKit selection creates highlight, resolves text and area anchors, and never mutates PDF bytes")
    func pdfkit_selection_anchor_and_immutability() async throws {
        let env = try ScratchVault()
        let pdfURL = try Self.makeSamplePDF(in: env.directory)
        let hashBefore = try Self.sha256Hex(of: pdfURL)

        let document = try #require(PDFDocument(url: pdfURL))
        #expect(document.pageCount == 2)

        let selection = try #require(
            document.findString("Survival peaked at the gap edge, not at the center.", withOptions: []).first
        )
        let draft = try #require(PdfAnchorBridge.extractSelection(selection, in: document))
        #expect(draft.page == 2)
        #expect(draft.quote == "Survival peaked at the gap edge, not at the center.")
        #expect(!draft.rects.isEmpty)
        #expect(draft.prefix?.contains("dry season") == true)
        #expect(draft.suffix?.contains("strongest response") == true)

        let textHighlight = try await env.highlights.create(
            input: CreatePdfHighlightInput(
                kind: .text,
                color: .yellow,
                sourceKind: .attachment,
                sourceId: "att-forest",
                ownerNoteId: "note-1",
                sourceFilename: "forest-ecology.pdf",
                page: draft.page,
                quote: draft.quote,
                prefix: draft.prefix,
                suffix: draft.suffix,
                rects: draft.rects,
                anchorState: .anchored,
                comment: "Check soil moisture"
            )
        )

        let areaHighlight = try await env.highlights.create(
            input: CreatePdfHighlightInput(
                kind: .area,
                color: .blue,
                sourceKind: .attachment,
                sourceId: "att-forest",
                ownerNoteId: "note-1",
                sourceFilename: "forest-ecology.pdf",
                page: 1,
                rects: [NormalizedRect(x: 0.1, y: 0.4, width: 0.6, height: 0.25)],
                anchorState: .anchored
            )
        )

        let pageInputs = PdfAnchorBridge.extractPageInputs(from: document)
        let resolved = PdfAnchorBridge.resolveHighlights(
            [textHighlight, areaHighlight],
            document: document,
            pageInputs: pageInputs
        )
        #expect(resolved.count == 2)

        let resolvedText = try #require(resolved.first { $0.id == textHighlight.id })
        #expect(resolvedText.page == 2)
        #expect(resolvedText.state == .anchored)
        #expect(!resolvedText.rects.isEmpty)

        let resolvedArea = try #require(resolved.first { $0.id == areaHighlight.id })
        #expect(resolvedArea.page == 1)
        #expect(resolvedArea.state == .anchored)
        #expect(resolvedArea.rects == [NormalizedRect(x: 0.1, y: 0.4, width: 0.6, height: 0.25)])

        // Adding in-memory overlay annotations and rendering night mode must never modify the PDF file on disk.
        let page2 = try #require(document.page(at: 1))
        let cropBox = page2.bounds(for: .cropBox)
        let overlay = PdfHighlightOverlayAnnotation(
            bounds: PdfAnchorBridge.denormalize(
                rect: try #require(resolvedText.rects.first),
                cropBox: cropBox,
                rotationDegrees: page2.rotation
            ),
            highlightId: textHighlight.id,
            color: .yellow,
            kind: .text,
            hasComment: true,
            isEmphasized: true,
            isNightMode: true
        )
        page2.addAnnotation(overlay)
        let hashAfter = try Self.sha256Hex(of: pdfURL)
        #expect(hashAfter == hashBefore)
    }

    @Test("mid-line phrase highlight stays tight to the phrase width rather than expanding to the full line")
    func mid_line_phrase_highlight_keeps_tight_width() async throws {
        let env = try ScratchVault()
        let pdfURL = try Self.makeSamplePDF(in: env.directory)
        let document = try #require(PDFDocument(url: pdfURL))
        let pageInputs = PdfAnchorBridge.extractPageInputs(from: document)

        let fullLineSelection = try #require(
            document.findString(
                "We censused 480 seedlings across twelve gaps after the dry season.",
                withOptions: []
            ).first
        )
        let fullLineDraft = try #require(PdfAnchorBridge.extractSelection(fullLineSelection, in: document))
        let fullLineWidth = try #require(fullLineDraft.rects.first).width

        let phraseSelection = try #require(document.findString("480 seedlings", withOptions: []).first)
        let phraseDraft = try #require(PdfAnchorBridge.extractSelection(phraseSelection, in: document))
        let expectedWidth = try #require(phraseDraft.rects.first).width
        #expect(expectedWidth < fullLineWidth * 0.35)

        let localRecord = try await env.highlights.create(
            input: CreatePdfHighlightInput(
                kind: .text,
                color: .yellow,
                sourceKind: .attachment,
                sourceId: "att-tight",
                ownerNoteId: "note-1",
                sourceFilename: "forest-ecology.pdf",
                page: phraseDraft.page,
                quote: phraseDraft.quote,
                prefix: phraseDraft.prefix,
                suffix: phraseDraft.suffix,
                rects: phraseDraft.rects,
                anchorState: .anchored
            )
        )
        // Cross-engine synced highlight with empty rects must still resolve tight sub-line rects.
        var syncedWithoutRects = localRecord
        syncedWithoutRects.id = "hl-synced-tight"
        syncedWithoutRects.rects = []

        let resolved = PdfAnchorBridge.resolveHighlights(
            [localRecord, syncedWithoutRects],
            document: document,
            pageInputs: pageInputs
        )
        for item in resolved {
            let rect = try #require(item.rects.first)
            #expect(item.page == 2)
            #expect(rect.width < fullLineWidth * 0.35)
            #expect(abs(rect.width - expectedWidth) < 0.02)
        }
    }

    @MainActor
    @Test("H5 State 3 downloadPdf transitions source.fileURL to local PDF and surfaces error when missing")
    func download_pdf_transitions_missing_bytes_to_local_url_and_surfaces_error() async throws {
        let env = try ScratchVault()
        let pdfURL = try Self.makeSamplePDF(in: env.directory)
        let missingSource = PdfHighlightSource(
            kind: .attachment,
            sourceId: "att-missing",
            ownerNoteId: "note-1",
            attachmentId: "att-missing",
            filename: "forest-ecology.pdf",
            fileURL: nil,
            remoteSize: 3_200_000
        )

        let incompleteFiller = PdfDownloadTestFiller(
            summary: AttachmentFetchSummary(downloaded: false, deferred: true, bytes: 0, localPath: nil)
        )
        let stuckVM = PdfReaderViewModel(
            source: missingSource,
            store: env.highlights,
            filler: incompleteFiller
        )
        await stuckVM.downloadPdf { nil }
        #expect(stuckVM.source.fileURL == nil)
        #expect(stuckVM.downloadError != nil)
        #expect(!stuckVM.isDownloadingPdf)

        let okFiller = PdfDownloadTestFiller(
            summary: AttachmentFetchSummary(downloaded: true, deferred: false, bytes: 4096, localPath: "forest-ecology.pdf")
        )
        let vm = PdfReaderViewModel(
            source: missingSource,
            store: env.highlights,
            filler: okFiller
        )
        await vm.downloadPdf { pdfURL }
        #expect(vm.source.fileURL == pdfURL)
        #expect(vm.downloadError == nil)
        #expect(!vm.isDownloadingPdf)
    }

    @MainActor
    @Test("in-PDF find emits distinct deduplication tokens per step and clears on empty query")
    func find_target_tokens_deduplicate_per_step() throws {
        let env = try ScratchVault()
        let pdfURL = try Self.makeSamplePDF(in: env.directory)
        let document = try #require(PDFDocument(url: pdfURL))
        let source = PdfHighlightSource(
            kind: .fileNote,
            sourceId: "file-1",
            ownerNoteId: nil,
            attachmentId: nil,
            filename: "forest-ecology.pdf",
            fileURL: pdfURL,
            remoteSize: nil
        )
        let vm = PdfReaderViewModel(source: source, store: env.highlights)
        vm.documentLoaded(document)
        vm.findQuery = "the"
        vm.runFind()

        let first = try #require(vm.activeFindTarget)
        #expect(vm.findMatches.count >= 2)
        vm.stepFind(by: 1)
        let second = try #require(vm.activeFindTarget)
        #expect(second.token != first.token)

        vm.findQuery = ""
        vm.runFind()
        #expect(vm.activeFindTarget == nil)
    }

    // MARK: - Offline Comment Lifecycle, Recolor, Soft-Delete & Undo

    @MainActor
    @Test("offline comment CRUD, 5-color recolor, delete/undo, and H5 failure draft preservation")
    func offline_comment_and_highlight_lifecycle() async throws {
        let env = try ScratchVault()
        let pdfURL = try Self.makeSamplePDF(in: env.directory)
        let source = PdfHighlightSource(
            kind: .fileNote,
            sourceId: "file-note-1",
            ownerNoteId: nil,
            attachmentId: "att-1",
            filename: "forest-ecology.pdf",
            fileURL: pdfURL,
            remoteSize: 3_200_000
        )

        var syncCalls = 0
        let vm = PdfReaderViewModel(
            source: source,
            store: env.highlights,
            filler: nil,
            reachability: OfflineReachability(),
            requestSync: { syncCalls += 1 }
        )
        await vm.load()
        #expect(vm.syncBadge == .offlinePending(0))

        let draft = PdfSelectionDraft(
            page: 2,
            quote: "Survival peaked at the gap edge, not at the center.",
            prefix: nil,
            suffix: nil,
            rects: [NormalizedRect(x: 0.1, y: 0.2, width: 0.7, height: 0.04)]
        )
        vm.openCommentComposer(for: draft, defaultColor: .yellow)
        vm.commentSheet?.draftText = "Compare soil moisture before planting."
        await vm.saveCommentSheet()

        #expect(vm.commentSheet == nil)
        #expect(vm.records.count == 1)
        let created = try #require(vm.records.first)
        #expect(created.comment == "Compare soil moisture before planting.")
        #expect(syncCalls == 1)

        // Recolor through all 5 colors
        for color in HighlightColor.allPalette {
            await vm.recolor(highlightId: created.id, color: color)
            #expect(vm.records.first?.color == color)
        }

        // Edit and then delete the comment offline
        vm.openCommentEditor(for: try #require(vm.records.first))
        vm.commentSheet?.draftText = "Updated offline observation."
        await vm.saveCommentSheet()
        #expect(vm.records.first?.comment == "Updated offline observation.")

        await vm.deleteComment(highlightId: created.id)
        #expect(vm.records.first?.comment == nil)

        // Soft delete and undo
        await vm.softDelete(highlightId: created.id)
        #expect(vm.records.isEmpty)
        #expect(vm.deletedToast?.highlightId == created.id)

        await vm.undoDelete()
        #expect(vm.records.count == 1)
        #expect(vm.records.first?.id == created.id)

        // H5 State 1: a local write failure preserves the draft text and surfaces saveError.
        let failingVM = PdfReaderViewModel(
            source: source,
            store: FailingPdfHighlightsStore(),
            filler: nil,
            reachability: OfflineReachability()
        )
        failingVM.openCommentComposer(for: draft, defaultColor: .rose)
        failingVM.commentSheet?.draftText = "Never lose this unsaved thought."
        await failingVM.saveCommentSheet()
        #expect(failingVM.commentSheet?.draftText == "Never lose this unsaved thought.")
        #expect(failingVM.commentSheet?.saveError != nil)
    }

    // MARK: - Note Citation Insertion, Block Parsing & Undo

    @Test("inserts Quote and Link citations into a real note, parses PdfCitationBlock, and undoes cleanly")
    func citation_insert_parse_and_undo() async throws {
        let env = try ScratchVault()
        let noteId = try await env.writer.create(title: "Planting protocol", folderPath: "Research")
        let record = try await env.highlights.create(
            input: CreatePdfHighlightInput(
                kind: .text,
                color: .yellow,
                sourceKind: .attachment,
                sourceId: "att-1",
                ownerNoteId: noteId,
                sourceFilename: "Chen & Vale, 2024.pdf",
                page: 8,
                quote: "Survival peaked at the gap edge, not at the center.",
                rects: [NormalizedRect(x: 0.1, y: 0.3, width: 0.7, height: 0.05)],
                anchorState: .anchored
            )
        )

        let quoteReceipt = try await PdfCitationInserter.insert(
            highlight: record,
            mode: .quote,
            intoNote: noteId,
            noteTitle: "Planting protocol",
            reader: env.reader,
            editor: env.editor
        )
        let blocksAfterQuote = try #require(try await env.reader.blocks(id: noteId))
        let quoteBlock = try #require(blocksAfterQuote.first { $0.id == quoteReceipt.blockId })
        let parsedQuote = try #require(PdfCitationBlock.of(quoteBlock))
        #expect(parsedQuote.highlightId == record.id)
        #expect(parsedQuote.isQuoteStyle)
        #expect(parsedQuote.quote == "Survival peaked at the gap edge, not at the center.")
        #expect(parsedQuote.sourceLabel.contains("p. 8"))

        let linkReceipt = try await PdfCitationInserter.insert(
            highlight: record,
            mode: .link,
            intoNote: noteId,
            noteTitle: "Planting protocol",
            reader: env.reader,
            editor: env.editor
        )
        let blocksAfterLink = try #require(try await env.reader.blocks(id: noteId))
        let linkBlock = try #require(blocksAfterLink.first { $0.id == linkReceipt.blockId })
        let parsedLink = try #require(PdfCitationBlock.of(linkBlock))
        #expect(parsedLink.highlightId == record.id)
        #expect(!parsedLink.isQuoteStyle)

        try await PdfCitationInserter.undo(receipt: quoteReceipt, editor: env.editor)
        let blocksAfterUndo = try #require(try await env.reader.blocks(id: noteId))
        #expect(!blocksAfterUndo.contains { $0.id == quoteReceipt.blockId })
    }

    // MARK: - AppLink & Sync Badge State Machine

    @MainActor
    @Test("AppLink parses, round-trips, and routes memry://pdf-highlight/<id>")
    func app_link_pdf_highlight_round_trip_and_routing() throws {
        let url = try #require(URL(string: "memry://pdf-highlight/hl-42"))
        let parsed = try #require(AppLink(url: url))
        #expect(parsed == AppLink(destination: .pdfHighlight(id: "hl-42")))
        #expect(parsed.waitsForSettingsScope)
        #expect(parsed.url.absoluteString == "memry://pdf-highlight/hl-42")
        #expect(PdfAnchorBridge.parseHighlightId(from: url) == "hl-42")

        let tasks = TasksRouter()
        let shell = AppLinkShell(
            openVault: "vault-1",
            isShown: { _ in true },
            today: { "2026-12-26" },
            tasks: tasks,
            journal: JournalRouter(today: "2026-12-26"),
            notes: NotesLinks(),
            inbox: InboxRouter(),
            calendar: CalendarLinks(),
            canCapture: true,
            canCreateNote: true,
            openSearch: {},
            openCapture: { _ in },
            newNote: {},
            prepareForNavigation: { _ in }
        )

        #expect(parsed.open(in: shell) == nil)
        #expect(tasks.selectedTab == .notes)
        #expect(PdfHighlightJumpRouter.shared.take() == "hl-42")

        let otherVault = AppLink(destination: .pdfHighlight(id: "hl-42"), vaultId: "vault-2")
        #expect(otherVault.open(in: shell) == .otherVault(.note))
    }

    @Test("sync badge resolves local-only, offline, pending, and synced states cleanly")
    func sync_badge_state_machine() {
        #expect(PdfHighlightSyncBadge.resolve(privacy: .localOnly, pending: 2, isOffline: true) == .localOnly)
        #expect(PdfHighlightSyncBadge.resolve(privacy: .syncable, pending: 1, isOffline: true) == .offlinePending(1))
        #expect(PdfHighlightSyncBadge.resolve(privacy: .syncable, pending: 3, isOffline: false) == .savedPending(3))
        #expect(PdfHighlightSyncBadge.resolve(privacy: .syncable, pending: 0, isOffline: false) == .synced)
    }

    @Test("all five highlight colors produce valid light and night-mode overlays")
    func highlight_colors_light_and_night() {
        #expect(HighlightColor.allPalette.count == 5)
        for color in HighlightColor.allPalette {
            #expect(!color.displayName.isEmpty)
            let light = color.overlayUIColor(nightMode: false, emphasized: false)
            let night = color.overlayUIColor(nightMode: true, emphasized: true)
            #expect(light != night)
        }
    }
}

// MARK: - Minimal Test Doubles

private final class OfflineReachability: Reachability, @unchecked Sendable {
    func current() -> Reachable { .offline }
    func observe(observer: ReachabilityObserver) {}
}

private final class PdfDownloadTestFiller: VaultFilling, @unchecked Sendable {
    let summary: AttachmentFetchSummary

    init(summary: AttachmentFetchSummary) {
        self.summary = summary
    }

    func isFirstSyncComplete() async throws -> Bool { true }
    func firstSync(progress: @escaping @MainActor @Sendable (SyncProgress) -> Void) async throws -> FirstSyncSummary {
        .none
    }
    func pullNoteBody(noteId: String) async throws -> BodyFetchSummary {
        BodyFetchSummary(updates: 0, baselines: 0, stopped: false)
    }
    func fetchAttachment(attachmentId: String, reachable: Reachable) async throws -> AttachmentFetchSummary {
        summary
    }
}

private struct FailingPdfHighlightsStore: PdfHighlightsStoring {
    enum Failure: Error { case diskFull }

    func create(input: CreatePdfHighlightInput) async throws -> PdfHighlightRecord { throw Failure.diskFull }
    func get(id: String) async throws -> PdfHighlightRecord? { nil }
    func resolveReference(id: String) async throws -> PdfHighlightReference { .notFound }
    func listForSource(sourceKind: SourceKind, sourceId: String) async throws -> [PdfHighlightRecord] { [] }
    func recolor(id: String, color: HighlightColor) async throws -> PdfHighlightRecord { throw Failure.diskFull }
    func setComment(id: String, comment: String?) async throws -> PdfHighlightRecord { throw Failure.diskFull }
    func softDelete(id: String) async throws -> PdfHighlightRecord { throw Failure.diskFull }
    func undoDelete(id: String) async throws -> PdfHighlightRecord { throw Failure.diskFull }
    func usedIn(highlightId: String) async throws -> PdfHighlightUsage {
        PdfHighlightUsage(notes: [], canvases: [], totalCount: 0, redacted: false)
    }
    func search(query: String, limit: UInt32) async throws -> [PdfHighlightSearchHit] { [] }
}

// MARK: - Live Simulator Window Rendering & Visual Verification

extension KeyWindowSuites {
    @MainActor
    @Suite("PDF Highlights live window", .serialized)
    struct PdfHighlightLiveWindowTests {
        @Test("PdfReaderView mounts PDFKit overlays, night mode, and citation surfaces cleanly")
        func renders_reader_overlays_and_panels_in_live_window() async throws {
            let dir = FileManager.default.temporaryDirectory
                .appendingPathComponent("memry-pdf-window-\(UUID().uuidString)")
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let pdfURL = try PdfHighlightTests.makeSamplePDF(in: dir)
            let vault = try Vault.open(vaultId: "vault-pdf-window", directory: dir.path)
            let keychain = TaskTestKeychain()
            let executor = CoreExecutor()
            let store = CorePdfHighlightsStore(vault: vault, store: keychain, executor: executor)
            let browse = VaultBrowseViewModel(vault: vault, executor: executor, store: keychain)

            let noteId = try await browse.writer?.create(title: "Planting protocol", folderPath: "Research")
            let doc = try #require(PDFDocument(url: pdfURL))
            let sel = try #require(
                doc.findString("Survival peaked at the gap edge, not at the center.", withOptions: []).first
            )
            let draft = try #require(PdfAnchorBridge.extractSelection(sel, in: doc))
            let hl = try await store.create(
                input: CreatePdfHighlightInput(
                    kind: .text,
                    color: .yellow,
                    sourceKind: .attachment,
                    sourceId: "att-forest",
                    ownerNoteId: noteId,
                    sourceFilename: "Light at the forest edge.pdf",
                    page: draft.page,
                    quote: draft.quote,
                    prefix: draft.prefix,
                    suffix: draft.suffix,
                    rects: draft.rects,
                    anchorState: .anchored,
                    comment: "Compare soil moisture before choosing the next planting site."
                )
            )
            _ = try await store.create(
                input: CreatePdfHighlightInput(
                    kind: .area,
                    color: .green,
                    sourceKind: .attachment,
                    sourceId: "att-forest",
                    ownerNoteId: noteId,
                    sourceFilename: "Light at the forest edge.pdf",
                    page: 1,
                    quote: "We paired each gap with a nearby closed-canopy plot.",
                    rects: [NormalizedRect(x: 0.09, y: 0.14, width: 0.78, height: 0.06)],
                    anchorState: .anchored
                )
            )

            let source = PdfHighlightSource(
                kind: .attachment,
                sourceId: "att-forest",
                ownerNoteId: noteId,
                attachmentId: "att-forest",
                filename: "Light at the forest edge.pdf",
                fileURL: pdfURL,
                remoteSize: 3_200_000
            )

            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            let isPad = UIDevice.current.userInterfaceIdiom == .pad
            window.frame = scene.effectiveGeometry.coordinateSpace.bounds
            defer {
                window.isHidden = true
                window.rootViewController = nil
            }

            let proofDir = ProcessInfo.processInfo.environment["MEMRY_PDF_PROOF_DIR"]
            let devicePrefix = isPad ? "ipad" : "iphone"

            func hasHighlightOverlay(_ highlightId: String, onPageIndex pageIndex: Int) -> Bool {
                guard let page = findPDFView(in: window)?.document?.page(at: pageIndex) else {
                    return false
                }
                return page.annotations
                    .compactMap { $0 as? PdfHighlightOverlayAnnotation }
                    .contains { $0.highlightId == highlightId }
            }

            func mount<V: View>(
                _ view: V,
                style: UIUserInterfaceStyle = .light,
                snapshot name: String? = nil,
                until ready: (() -> Bool)? = nil
            ) async {
                window.overrideUserInterfaceStyle = style
                window.rootViewController = UIHostingController(rootView: view)
                window.makeKeyAndVisible()
                window.layoutIfNeeded()
                if let ready {
                    let deadline = ContinuousClock.now + .seconds(5)
                    while !ready(), ContinuousClock.now < deadline {
                        try? await Task.sleep(for: .milliseconds(50))
                        window.layoutIfNeeded()
                    }
                } else {
                    try? await Task.sleep(for: .milliseconds(150))
                    window.layoutIfNeeded()
                }
                if let name, let proofDir {
                    try? FileManager.default.createDirectory(atPath: proofDir, withIntermediateDirectories: true)
                    let renderer = UIGraphicsImageRenderer(bounds: window.bounds)
                    let image = renderer.image { _ in
                        window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
                    }
                    let outURL = URL(fileURLWithPath: proofDir).appendingPathComponent("\(devicePrefix)-\(name).png")
                    try? image.pngData()?.write(to: outURL)
                }
            }

            // 1. Live PdfReaderView (Light mode) — verify PDFView mounted & overlays attached
            await mount(
                PdfReaderView(
                    source: source,
                    store: store,
                    initialPage: 2,
                    initialHighlightId: hl.id
                )
                .environment(\.vaultBrowse, browse)
                .environment(\.pdfHighlights, store),
                style: .light,
                snapshot: "reader-light",
                until: { hasHighlightOverlay(hl.id, onPageIndex: 1) }
            )

            let pdfView = findPDFView(in: window)
            let loadedDoc = try #require(pdfView?.document)
            #expect(loadedDoc.pageCount == 2)
            let page2 = try #require(loadedDoc.page(at: 1))
            let overlays = page2.annotations.compactMap { $0 as? PdfHighlightOverlayAnnotation }
            #expect(overlays.contains { $0.highlightId == hl.id })

            // 2. Dark / Night reading mode (Paper F6)
            await mount(
                PdfReaderView(
                    source: source,
                    store: store,
                    initialPage: 2,
                    initialHighlightId: hl.id
                )
                .environment(\.vaultBrowse, browse)
                .environment(\.pdfHighlights, store),
                style: .dark,
                snapshot: "reader-dark",
                until: { hasHighlightOverlay(hl.id, onPageIndex: 1) }
            )
            #expect(hasHighlightOverlay(hl.id, onPageIndex: 1))

            // 3. Side-by-side / Highlights panel & Comment sheet & Citation card & H5 State 3
            let panelVM = PdfReaderViewModel(
                source: source,
                store: store,
                reachability: OfflineReachability(),
                initialPage: 2,
                initialHighlightId: hl.id
            )
            await panelVM.load()

            if isPad {
                await mount(
                    HStack(spacing: 0) {
                        PdfKitCanvasView(
                            url: pdfURL,
                            highlights: panelVM.resolved,
                            selectedHighlightId: hl.id,
                            flashedHighlightId: hl.id,
                            nightMode: false,
                            interactive: true,
                            jumpTarget: PdfJumpTarget(page: 2, highlightId: hl.id, rects: hl.rects)
                        )
                        Divider().overlay(Tokens.Line.border.color)
                        PdfHighlightsPanel(
                            model: panelVM,
                            isSheet: false,
                            dismiss: {},
                            onSelectHighlight: { _ in }
                        )
                        .frame(width: Tokens.Size.rail)
                    }
                    .background(Tokens.Canvas.background.color),
                    style: .light,
                    snapshot: "split-highlights",
                    until: { hasHighlightOverlay(hl.id, onPageIndex: 1) }
                )
            } else {
                await mount(
                    PdfHighlightsPanel(
                        model: panelVM,
                        isSheet: true,
                        dismiss: {},
                        onSelectHighlight: { _ in }
                    ),
                    style: .light,
                    snapshot: "highlights-sheet"
                )
            }

            let citation = PdfCitationBlock(
                highlightId: hl.id,
                quote: hl.quote,
                sourceLabel: PdfCitationInserter.sourceLabel(filename: hl.sourceFilename, page: hl.page),
                isQuoteStyle: true
            )
            await mount(
                ScrollView {
                    VStack(alignment: .leading, spacing: Tokens.Space.section) {
                        EmbeddedPdfCard(source: source, previewWidth: isPad ? 720 : 345)
                        PdfHighlightCitationCard(citation: citation)
                        PdfMissingBytesView(
                            source: PdfHighlightSource(
                                kind: .attachment,
                                sourceId: "att-forest",
                                ownerNoteId: noteId,
                                attachmentId: "att-forest",
                                filename: "Light at the forest edge.pdf",
                                fileURL: nil,
                                remoteSize: 3_200_000
                            ),
                            highlight: hl,
                            isDownloading: false,
                            error: nil,
                            onDownload: {}
                        )
                        .frame(height: 360)
                    }
                    .padding(Tokens.Space.inset)
                }
                .background(Tokens.Canvas.background.color)
                .environment(\.vaultBrowse, browse)
                .environment(\.pdfHighlights, store),
                style: .light,
                snapshot: "embedded-citation-h5",
                until: { findPDFView(in: window)?.document != nil }
            )
        }

        private func findPDFView(in view: UIView) -> AnnotatablePDFView? {
            if let match = view as? AnnotatablePDFView { return match }
            for sub in view.subviews {
                if let found = findPDFView(in: sub) { return found }
            }
            return nil
        }
    }
}
