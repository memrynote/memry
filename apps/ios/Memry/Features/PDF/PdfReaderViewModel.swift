import Foundation
import MemryCore
import Observation
import PDFKit

// State and domain operations for the interactive PDF reader (Paper F1-F6, H5).
// Owns highlights CRUD, anchor resolution, offline comment editing, filter &
// search, jump-to-passage flash, and missing-PDF download state.

@MainActor
@Observable
final class PdfReaderViewModel {
    struct DeletedToast: Equatable {
        let highlightId: String
    }

    var source: PdfHighlightSource
    let store: (any PdfHighlightsStoring)?
    let filler: (any VaultFilling)?
    let reachability: (any Reachability)?
    let requestSync: (@MainActor () -> Void)?

    private(set) var records: [PdfHighlightRecord] = []
    private(set) var resolved: [ResolvedPdfHighlight] = []
    private(set) var privacy: PdfSourcePrivacy = .syncable
    private(set) var syncBadge: PdfHighlightSyncBadge = .synced

    var currentPage: Int = 1
    var totalPages: Int = 1
    var activeSelection: PdfSelectionDraft?
    var selectedHighlightId: String?
    var flashedHighlightId: String?
    var jumpTarget: PdfJumpTarget?

    // Highlights panel / sheet filter & search
    var searchQuery = ""
    var colorFilter: HighlightColor?

    // In-PDF find
    var isFinding = false
    var findQuery = ""
    private(set) var findMatches: [PDFSelection] = []
    private(set) var findIndex: Int = 0
    var activeFindTarget: PdfFindTarget?

    // Sheets, errors, and toasts
    var commentSheet: PdfCommentSheetState?
    var addToNoteTarget: PdfHighlightRecord?
    var citationReceipt: PdfCitationReceipt?
    var deletedToast: DeletedToast?
    var actionError: UserFacingError?

    // H5 State 3: missing PDF bytes download
    var isDownloadingPdf = false
    var downloadError: UserFacingError?

    @ObservationIgnored private var cachedPageInputs: [PdfPageTextInput] = []
    @ObservationIgnored private weak var loadedDocument: PDFDocument?
    @ObservationIgnored private var flashTask: Task<Void, Never>?

    init(
        source: PdfHighlightSource,
        store: (any PdfHighlightsStoring)?,
        filler: (any VaultFilling)? = nil,
        reachability: (any Reachability)? = PathReachability.forAttachments,
        initialPage: Int? = nil,
        initialHighlightId: String? = nil,
        requestSync: (@MainActor () -> Void)? = nil
    ) {
        self.source = source
        self.store = store
        self.filler = filler
        self.reachability = reachability
        self.requestSync = requestSync
        if let initialPage, initialPage >= 1 {
            self.currentPage = initialPage
            self.jumpTarget = PdfJumpTarget(page: initialPage, highlightId: initialHighlightId)
        }
        self.selectedHighlightId = initialHighlightId
        self.flashedHighlightId = initialHighlightId
    }

    var canEdit: Bool { store != nil }

    var filteredHighlights: [ResolvedPdfHighlight] {
        let trimmed = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        return resolved.filter { item in
            if let colorFilter, item.record.color != colorFilter { return false }
            guard !trimmed.isEmpty else { return true }
            let inQuote = item.record.quote?.localizedStandardContains(trimmed) == true
            let inComment = item.record.comment?.localizedStandardContains(trimmed) == true
            let inPage = "page \(item.page)".localizedStandardContains(trimmed)
            return inQuote || inComment || inPage
        }
    }

    var focusedHighlight: PdfHighlightRecord? {
        if let id = selectedHighlightId, let match = records.first(where: { $0.id == id }) {
            return match
        }
        return records.first
    }

    // MARK: - Loading & Resolution

    func load() async {
        await refreshHighlights()
        await refreshSyncBadge()
    }

    func refreshHighlights() async {
        guard let store else { return }
        do {
            let list = try await store.listForSource(sourceKind: source.kind, sourceId: source.sourceId)
            records = list.filter { $0.deletedAt == nil }
            privacy = (try? await store.sourcePrivacy(
                sourceKind: source.kind, sourceId: source.sourceId, ownerNoteId: source.ownerNoteId
            )) ?? .syncable
            recomputeResolved()
            if let initialId = flashedHighlightId,
               let target = resolved.first(where: { $0.id == initialId }) {
                jumpTarget = PdfJumpTarget(
                    page: Int(target.page), highlightId: target.id, rects: target.rects
                )
                scheduleFlashClear()
            }
        } catch {
            if Task.isCancelled { return }
            let mapped = ErrorMapping.userFacing(error)
            Log.storage.error("pdf highlights could not be loaded", .code(mapped.code))
            actionError = mapped
        }
    }

    func refreshSyncBadge() async {
        let isOffline = (reachability?.current() ?? PathReachability.unknownPath) == .offline
        let pending = (try? await filler?.pendingChanges()) ?? 0
        syncBadge = PdfHighlightSyncBadge.resolve(
            privacy: privacy, pending: pending, isOffline: isOffline
        )
    }

    func documentLoaded(_ document: PDFDocument) {
        loadedDocument = document
        totalPages = max(1, document.pageCount)
        cachedPageInputs = PdfAnchorBridge.extractPageInputs(from: document)
        recomputeResolved()
    }

    private func recomputeResolved() {
        resolved = PdfAnchorBridge.resolveHighlights(
            records,
            document: loadedDocument,
            pageInputs: cachedPageInputs
        )
            .sorted { lhs, rhs in
                if lhs.page != rhs.page { return lhs.page < rhs.page }
                let ly = lhs.rects.first?.y ?? 0
                let ry = rhs.rects.first?.y ?? 0
                if abs(ly - ry) > 0.001 { return ly < ry }
                return lhs.record.createdAt < rhs.record.createdAt
            }
    }

    // MARK: - Highlight Creation & Editing

    func createHighlight(from draft: PdfSelectionDraft, color: HighlightColor, comment: String? = nil) async -> PdfHighlightRecord? {
        guard let store else { return nil }
        let input = CreatePdfHighlightInput(
            id: nil,
            kind: .text,
            color: color,
            sourceKind: source.kind,
            sourceId: source.sourceId,
            ownerNoteId: source.ownerNoteId,
            sourceHash: nil,
            sourceFilename: source.filename,
            page: draft.page,
            quote: draft.quote,
            prefix: draft.prefix,
            suffix: draft.suffix,
            rects: draft.rects,
            anchorState: .anchored,
            comment: comment
        )
        do {
            let created = try await store.create(input: input)
            activeSelection = nil
            selectedHighlightId = created.id
            await refreshHighlights()
            requestSync?()
            await refreshSyncBadge()
            return created
        } catch {
            let mapped = ErrorMapping.userFacing(error)
            Log.storage.error("pdf highlight could not be created", .code(mapped.code))
            actionError = mapped
            return nil
        }
    }

    func recolor(highlightId: String, color: HighlightColor) async {
        guard let store else { return }
        do {
            _ = try await store.recolor(id: highlightId, color: color)
            await refreshHighlights()
            requestSync?()
            await refreshSyncBadge()
        } catch {
            actionError = ErrorMapping.userFacing(error)
        }
    }

    func openCommentComposer(for draft: PdfSelectionDraft, defaultColor: HighlightColor = .yellow) {
        commentSheet = PdfCommentSheetState(mode: .newSelection(draft, defaultColor), draftText: "")
    }

    func openCommentEditor(for record: PdfHighlightRecord) {
        commentSheet = PdfCommentSheetState(mode: .existing(record), draftText: record.comment ?? "")
    }

    /// Saves the comment locally first (Paper H5): on local write failure keeps
    /// the sheet and draft intact so the user can retry or copy their text.
    func saveCommentSheet() async {
        guard let store, var sheet = commentSheet else { return }
        sheet.isSaving = true
        sheet.saveError = nil
        commentSheet = sheet

        let trimmed = sheet.draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        let value: String? = trimmed.isEmpty ? nil : trimmed

        do {
            switch sheet.mode {
            case let .existing(record):
                _ = try await store.setComment(id: record.id, comment: value)
                selectedHighlightId = record.id
            case let .newSelection(draft, color):
                let input = CreatePdfHighlightInput(
                    id: nil,
                    kind: .text,
                    color: color,
                    sourceKind: source.kind,
                    sourceId: source.sourceId,
                    ownerNoteId: source.ownerNoteId,
                    sourceHash: nil,
                    sourceFilename: source.filename,
                    page: draft.page,
                    quote: draft.quote,
                    prefix: draft.prefix,
                    suffix: draft.suffix,
                    rects: draft.rects,
                    anchorState: .anchored,
                    comment: value
                )
                let created = try await store.create(input: input)
                activeSelection = nil
                selectedHighlightId = created.id
            }
            commentSheet = nil
            await refreshHighlights()
            requestSync?()
            await refreshSyncBadge()
        } catch {
            // H5 State 1: preserve the draft and surface recovery actions.
            let mapped = ErrorMapping.userFacing(error)
            Log.storage.error("pdf highlight comment could not be saved", .code(mapped.code))
            sheet.isSaving = false
            sheet.saveError = mapped
            commentSheet = sheet
        }
    }

    func deleteComment(highlightId: String) async {
        guard let store else { return }
        do {
            _ = try await store.setComment(id: highlightId, comment: nil)
            commentSheet = nil
            await refreshHighlights()
            requestSync?()
            await refreshSyncBadge()
        } catch {
            actionError = ErrorMapping.userFacing(error)
        }
    }

    func softDelete(highlightId: String) async {
        guard let store else { return }
        do {
            _ = try await store.softDelete(id: highlightId)
            if selectedHighlightId == highlightId { selectedHighlightId = nil }
            deletedToast = DeletedToast(highlightId: highlightId)
            await refreshHighlights()
            requestSync?()
            await refreshSyncBadge()
        } catch {
            actionError = ErrorMapping.userFacing(error)
        }
    }

    func undoDelete() async {
        guard let store, let toast = deletedToast else { return }
        deletedToast = nil
        do {
            let restored = try await store.undoDelete(id: toast.highlightId)
            selectedHighlightId = restored.id
            await refreshHighlights()
            requestSync?()
            await refreshSyncBadge()
        } catch {
            actionError = ErrorMapping.userFacing(error)
        }
    }

    // MARK: - Navigation & In-PDF Find

    func jump(to highlight: ResolvedPdfHighlight) {
        selectedHighlightId = highlight.id
        flashedHighlightId = highlight.id
        currentPage = Int(highlight.page)
        jumpTarget = PdfJumpTarget(
            page: Int(highlight.page),
            highlightId: highlight.id,
            rects: highlight.rects
        )
        scheduleFlashClear()
    }

    func stepPage(by delta: Int) {
        let next = min(max(currentPage + delta, 1), totalPages)
        guard next != currentPage else { return }
        currentPage = next
        jumpTarget = PdfJumpTarget(page: next)
    }

    func runFind() {
        let needle = findQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !needle.isEmpty, let document = loadedDocument else {
            findMatches = []
            findIndex = 0
            activeFindTarget = nil
            return
        }
        findMatches = document.findString(needle, withOptions: [.caseInsensitive])
        findIndex = 0
        activeFindTarget = findMatches.first.map(PdfFindTarget.init)
    }

    func stepFind(by delta: Int) {
        guard !findMatches.isEmpty else { return }
        findIndex = (findIndex + delta + findMatches.count) % findMatches.count
        activeFindTarget = PdfFindTarget(selection: findMatches[findIndex])
    }

    // MARK: - Missing PDF Download (H5 State 3)

    func downloadPdf(resolveURL: @escaping () async -> URL?) async {
        guard !isDownloadingPdf else { return }
        guard let filler, let attachmentId = source.attachmentId else {
            downloadError = UserFacingError(
                code: "pdf.downloadUnavailable",
                title: String(localized: "Couldn't download this PDF."),
                guidance: String(localized: "Reconnect or open the note again to try downloading."),
                recourse: .retry,
                isUserVisible: true
            )
            return
        }
        isDownloadingPdf = true
        downloadError = nil
        do {
            let summary = try await filler.fetchAttachment(attachmentId: attachmentId, reachable: .wifi)
            if let local = await resolveURL() {
                source.fileURL = local
                isDownloadingPdf = false
                return
            }
            isDownloadingPdf = false
            downloadError = UserFacingError(
                code: summary.downloaded ? "pdf.missingLocalBytes" : "pdf.downloadIncomplete",
                title: String(localized: "Couldn't open the downloaded PDF."),
                guidance: String(localized: "Check your connection and try again."),
                recourse: .retry,
                isUserVisible: true
            )
        } catch {
            isDownloadingPdf = false
            downloadError = ErrorMapping.userFacing(error)
        }
    }

    private func scheduleFlashClear() {
        flashTask?.cancel()
        flashTask = Task {
            try? await Task.sleep(for: .seconds(1.6))
            guard !Task.isCancelled else { return }
            flashedHighlightId = nil
        }
    }
}
