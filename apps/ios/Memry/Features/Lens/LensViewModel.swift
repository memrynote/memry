import Foundation
import MemryCore
import Observation
import SwiftUI
import UIKit

// Lens step 05 (#5978). Unified Lens capture & review view model: page
// management, lazy incremental Vision OCR caching, editable OCR preview,
// suggested title pre-fill, off-main-actor PDF/image payload preparation,
// and single-flight save through `LensSavePipeline`.

@MainActor
@Observable
final class LensViewModel {
    static let maxPages = 100

    let request: LensLaunchRequest

    private(set) var pages: [LensCapturedPage] = []
    var selectedPageId: UUID?
    var outputMode: LensOutputMode {
        didSet {
            if !isUpdatingOutputModeInternally, outputMode != oldValue {
                hasUserSelectedOutputMode = true
            }
        }
    }
    var destination: LensDestination {
        didSet { handleDestinationChange(from: oldValue) }
    }
    private(set) var ocrState: LensOCRState = .idle
    var editableText: String = "" {
        didSet {
            if !isApplyingAutoOCRText, editableText != oldValue {
                hasUserEditedText = true
            }
        }
    }
    /// Pages changed after the user edited `editableText`; edits are never overwritten silently.
    private(set) var isEditedTextStale = false
    private(set) var saveState: LensSaveState = .idle
    private(set) var hasEverCapturedPages = false
    private(set) var shouldDismissOnEmptyCancel = false

    @ObservationIgnored private let recognizer: any LensTextRecognizing
    @ObservationIgnored private let saveAction: LensSaveAction
    @ObservationIgnored private let pdfBuilder: LensPDFBuildAction
    @ObservationIgnored private let imageEncoder: LensImageEncodeAction
    @ObservationIgnored private let clock: @Sendable () -> Date

    @ObservationIgnored private var ocrCache = LensOCRPageCache()
    @ObservationIgnored private var lastAssembledText = ""
    @ObservationIgnored private var ocrTask: Task<Void, Never>?
    @ObservationIgnored private var ocrGeneration: UInt64 = 0
    @ObservationIgnored private var hasUserSelectedOutputMode = false
    @ObservationIgnored private var hasUserEditedText = false
    @ObservationIgnored private var hasUserEditedNewNoteTitle = false
    @ObservationIgnored private var isUpdatingOutputModeInternally = false
    @ObservationIgnored private var isUpdatingDestinationInternally = false
    @ObservationIgnored private var isApplyingAutoOCRText = false

    convenience init(
        request: LensLaunchRequest,
        pipeline: LensSavePipeline,
        recognizer: any LensTextRecognizing = VisionLensOCR(),
        pdfBuilder: @escaping LensPDFBuildAction = LensPayloadDefaults.buildPDF,
        imageEncoder: @escaping LensImageEncodeAction = LensPayloadDefaults.encodeImages,
        clock: @escaping @Sendable () -> Date = Date.init,
        initialPages: [UIImage] = []
    ) {
        self.init(
            request: request,
            saveAction: { await pipeline.save($0, to: $1) },
            recognizer: recognizer, pdfBuilder: pdfBuilder,
            imageEncoder: imageEncoder, clock: clock, initialPages: initialPages
        )
    }

    init(
        request: LensLaunchRequest,
        saveAction: @escaping LensSaveAction,
        recognizer: any LensTextRecognizing = VisionLensOCR(),
        pdfBuilder: @escaping LensPDFBuildAction = LensPayloadDefaults.buildPDF,
        imageEncoder: @escaping LensImageEncodeAction = LensPayloadDefaults.encodeImages,
        clock: @escaping @Sendable () -> Date = Date.init,
        initialPages: [UIImage] = []
    ) {
        self.request = request
        self.outputMode = request.initialSource.defaultOutputMode
        self.destination = request.defaultDestination
        self.saveAction = saveAction
        self.recognizer = recognizer
        self.pdfBuilder = pdfBuilder
        self.imageEncoder = imageEncoder
        self.clock = clock
        if case let .newNote(title, _) = request.defaultDestination {
            hasUserEditedNewNoteTitle = !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        if !initialPages.isEmpty { appendPages(initialPages) }
    }

    // MARK: - Derived state

    var suggestedTitle: String {
        if case let .ready(doc) = ocrState, let title = doc.suggestedTitle { return title }
        return ""
    }

    var formattedEditableParagraphs: [String] { LensTextFormatter.format(editableText).paragraphs }
    var hasRecognizedOrEditedText: Bool { !formattedEditableParagraphs.isEmpty }
    var remainingPageCapacity: Int { max(0, Self.maxPages - pages.count) }
    var pageCountLabel: String { pages.count == 1 ? "1 page" : "\(pages.count) pages" }

    var ocrFoundNoText: Bool {
        if case let .ready(doc) = ocrState {
            return doc.combinedText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        return false
    }

    var isDestinationValid: Bool {
        switch destination {
        case let .currentNote(id, _), let .existingNote(id, _):
            !id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case let .journal(date): JournalDates.date(date) != nil
        case .newNote, .inbox: true
        }
    }

    var canSave: Bool {
        guard !pages.isEmpty, !saveState.isBusy, isDestinationValid else { return false }
        return outputMode == .ocrText ? (!ocrState.isRunning && hasRecognizedOrEditedText) : true
    }

    var selectedPageIndex: Int? {
        guard let selectedPageId else { return pages.isEmpty ? nil : 0 }
        return pages.firstIndex { $0.id == selectedPageId }
    }

    // MARK: - Page management

    func appendPages(_ images: [UIImage], from source: LensCaptureSource? = nil) {
        guard !saveState.isBusy else { return }
        let capacity = remainingPageCapacity
        guard capacity > 0 else { return }
        let valid = images
            .filter { $0.size.width > 0 && $0.size.height > 0 }
            .prefix(capacity)
            .map { LensCapturedPage(image: $0) }
        guard !valid.isEmpty else { return }

        if pages.isEmpty, !hasUserSelectedOutputMode, let source, source != .chooseSource {
            isUpdatingOutputModeInternally = true
            outputMode = source.defaultOutputMode
            isUpdatingOutputModeInternally = false
        }
        pages.append(contentsOf: valid)
        hasEverCapturedPages = true
        shouldDismissOnEmptyCancel = false
        selectedPageId = valid.first?.id ?? pages.first?.id
        refreshOCR()
    }

    func removePage(id: UUID) {
        guard !saveState.isBusy, let index = pages.firstIndex(where: { $0.id == id }) else { return }
        pages.remove(at: index)
        ocrCache.remove(id)
        if selectedPageId == id {
            selectedPageId = pages.isEmpty ? nil : pages[min(index, pages.count - 1)].id
        }
        if pages.isEmpty { refreshOCR() } else { reassembleOCR() }
    }

    func movePage(fromOffsets source: IndexSet, toOffset destination: Int) {
        guard !saveState.isBusy, !pages.isEmpty else { return }
        pages.move(fromOffsets: source, toOffset: destination)
        reassembleOCR()
    }

    func movePage(id: UUID, by delta: Int) {
        guard !saveState.isBusy, let index = pages.firstIndex(where: { $0.id == id }) else { return }
        let target = index + delta
        guard target >= 0, target < pages.count else { return }
        let page = pages.remove(at: index)
        pages.insert(page, at: target)
        reassembleOCR()
    }

    func retakeAll() {
        guard !saveState.isBusy else { return }
        cancelOCR()
        pages.removeAll()
        ocrCache.removeAll()
        selectedPageId = nil
        ocrState = .idle
        applyAssembledOCRText("")
        saveState = .idle
    }

    /// Replaces the user's edited text with the text recognized from the current pages.
    func applyAssembledOCRText() { applyAssembledOCRText(lastAssembledText) }

    func handleInitialCaptureCancelled() {
        if request.initialSource != .chooseSource, !hasEverCapturedPages, pages.isEmpty {
            shouldDismissOnEmptyCancel = true
        }
    }

    func retryOCR() { refreshOCR(force: true) }
    func dismissSaveFailure() { if case .failed = saveState { saveState = .idle } }
    func cancelPendingWork() { cancelOCR() }

    // MARK: - Save

    func save() async -> LensReceipt? {
        guard !saveState.isBusy, canSave else { return nil }
        let currentPages = pages
        let currentMode = outputMode
        let currentDestination = destination

        guard let attachments = await buildAttachments(for: currentMode, pages: currentPages) else {
            return nil
        }
        let paragraphs = currentMode.includesText ? formattedEditableParagraphs : []
        if currentMode == .ocrText, paragraphs.isEmpty {
            saveState = .failed(ErrorMapping.lensEmptyPayload)
            return nil
        }

        let payload = LensPreparedPayload(
            mode: currentMode,
            attachments: attachments,
            paragraphs: paragraphs,
            suggestedTitle: suggestedTitle
        )
        saveState = .saving
        switch await saveAction(payload, currentDestination) {
        case let .success(receipt):
            saveState = .saved
            return receipt
        case let .failure(error):
            saveState = .failed(error)
            return nil
        }
    }
}

// MARK: - Incremental OCR & payload helpers

private extension LensViewModel {
    func buildAttachments(
        for mode: LensOutputMode,
        pages snapshot: [LensCapturedPage]
    ) async -> [AttachmentPayload]? {
        let images = snapshot.map(\.image)
        let now = clock()
        switch mode {
        case .searchablePDF, .documentAndText:
            saveState = .buildingPDF
            if ocrState.isRunning, let inFlight = ocrTask { await inFlight.value }
            let ocrPages = ocrCache.assemble(snapshot, fillingGaps: false)
            guard let pdfData = await pdfBuilder(images, ocrPages) else {
                Log.capture.error("lens searchable pdf build failed", .code("lens.pdf.buildFailed"))
                saveState = .failed(ErrorMapping.lensPDFBuildFailed)
                return nil
            }
            let filename = NoteAttachmentComposer.capturedName("scan", at: now, extension: "pdf")
            return [AttachmentPayload(filename: filename, mimeType: "application/pdf", bytes: pdfData)]
        case .images:
            saveState = .saving
            let encoded = await imageEncoder(images, now)
            if encoded.isEmpty {
                saveState = .failed(ErrorMapping.lensEmptyPayload)
                return nil
            }
            return encoded
        case .ocrText:
            saveState = .saving
            return []
        }
    }

    func cancelOCR() {
        ocrGeneration &+= 1
        ocrTask?.cancel()
        ocrTask = nil
    }

    /// Page order or membership changed. A running batch publishes in the
    /// current page order when it finishes, so it is never cancelled here.
    func reassembleOCR() {
        guard !ocrState.isRunning else { return }
        refreshOCR()
    }

    func refreshOCR(force: Bool = false) {
        cancelOCR()
        guard !pages.isEmpty else {
            ocrState = .idle
            lastAssembledText = ""
            if !hasUserEditedText { applyAutoOCRText("") }
            return
        }
        if force, pages.allSatisfy({ ocrCache.contains($0.id) }) {
            ocrCache.removeAll()
        }
        let missing = pages.filter { !ocrCache.contains($0.id) }
        if missing.isEmpty {
            publishAssembledOCRDocument()
            return
        }

        let generation = ocrGeneration
        let cachedCount = pages.count - missing.count
        let totalCount = pages.count
        ocrState = .running(completed: cachedCount, total: totalCount)
        ocrTask = Task { @MainActor [weak self] in
            await self?.runIncrementalOCR(
                missing: missing, generation: generation, cachedCount: cachedCount, totalCount: totalCount
            )
        }
    }

    func runIncrementalOCR(
        missing: [LensCapturedPage], generation: UInt64, cachedCount: Int, totalCount: Int
    ) async {
        do {
            let doc = try await recognizer.recognize(images: missing.map(\.image)) { done, _ in
                Task { @MainActor [weak self] in
                    guard let self, self.ocrGeneration == generation, self.ocrState.isRunning else { return }
                    self.ocrState = .running(completed: min(cachedCount + done, totalCount), total: totalCount)
                }
            }
            guard !Task.isCancelled, ocrGeneration == generation else { return }
            for (offset, page) in missing.enumerated()
                where offset < doc.pages.count && pages.contains(where: { $0.id == page.id }) {
                ocrCache.store(doc.pages[offset], for: page.id)
            }
            publishAssembledOCRDocument()
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled, ocrGeneration == generation else { return }
            Log.capture.error("lens ocr failed", .code("lens.ocr.failed"))
            ocrState = .failed(ErrorMapping.lensOCRFailed)
        }
    }

    func publishAssembledOCRDocument() {
        let assembledPages = ocrCache.assemble(pages, fillingGaps: true)
        ocrState = .ready(LensOCRDocument(pages: assembledPages))
        let assembledText = LensTextFormatter.format(chunks: assembledPages.map(\.fullText)).plainText
        if !hasUserEditedText {
            applyAutoOCRText(assembledText)
        } else if assembledText != lastAssembledText {
            isEditedTextStale = true
        }
        lastAssembledText = assembledText
        prefillSuggestedTitleIfNeeded()
    }

    func applyAssembledOCRText(_ text: String) {
        hasUserEditedText = false
        isEditedTextStale = false
        lastAssembledText = text
        applyAutoOCRText(text)
    }

    func applyAutoOCRText(_ text: String) {
        isApplyingAutoOCRText = true
        editableText = text
        isApplyingAutoOCRText = false
    }

    func prefillSuggestedTitleIfNeeded() {
        guard !hasUserEditedNewNoteTitle, !suggestedTitle.isEmpty else { return }
        if case let .newNote(title, folder) = destination,
           title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            isUpdatingDestinationInternally = true
            destination = .newNote(title: suggestedTitle, folderPath: folder)
            isUpdatingDestinationInternally = false
        }
    }

    func handleDestinationChange(from oldValue: LensDestination) {
        guard !isUpdatingDestinationInternally else { return }
        if case let .newNote(newTitle, folder) = destination {
            if case let .newNote(oldTitle, _) = oldValue {
                if newTitle != oldTitle { hasUserEditedNewNoteTitle = true }
            } else if newTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                      !hasUserEditedNewNoteTitle,
                      !suggestedTitle.isEmpty {
                isUpdatingDestinationInternally = true
                destination = .newNote(title: suggestedTitle, folderPath: folder)
                isUpdatingDestinationInternally = false
            }
        }
    }
}
