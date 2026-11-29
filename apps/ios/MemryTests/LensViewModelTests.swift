import Foundation
import MemryCore
import PDFKit
import Synchronization
import Testing
import UIKit

@testable import Memry

@Suite("LensViewModel", .serialized)
@MainActor
struct LensViewModelTests {
    // MARK: - Default output modes & launch requests

    @Test("Default output mode matches capture source and chooseSource adapts on first pages")
    func defaultModePerSource() {
        let harness = LensHarness()
        let scanModel = makeModel(source: .documentScan, harness: harness)
        let cameraModel = makeModel(source: .cameraPhoto, harness: harness)
        let libraryModel = makeModel(source: .photoLibrary, harness: harness)
        let chooseModel = makeModel(source: .chooseSource, harness: harness)

        #expect(scanModel.outputMode == .searchablePDF)
        #expect(cameraModel.outputMode == .images)
        #expect(libraryModel.outputMode == .images)
        #expect(chooseModel.outputMode == .images)

        chooseModel.appendPages([makeTestImage(color: .systemBlue)], from: .documentScan)
        #expect(chooseModel.outputMode == .searchablePDF)

        // Manual choice before capture is respected.
        let manualChoose = makeModel(source: .chooseSource, harness: harness)
        manualChoose.outputMode = .ocrText
        manualChoose.appendPages([makeTestImage(color: .systemGreen)], from: .documentScan)
        #expect(manualChoose.outputMode == .ocrText)
    }

    // MARK: - Page management & incremental OCR cache

    @Test("Appending, reordering, and deleting pages reuses cached OCR and pre-fills new note title")
    func pageOperationsAndIncrementalOCRCache() async {
        let ocr = StubLensOCR(pagesByBatch: [
            [
                LensOCRPage(pageIndex: 0, lines: [ocrLine("Invoice #1042")], fullText: "Invoice #1042"),
                LensOCRPage(pageIndex: 1, lines: [ocrLine("Total: $48.00")], fullText: "Total: $48.00")
            ],
            [
                LensOCRPage(pageIndex: 0, lines: [ocrLine("Thank you")], fullText: "Thank you")
            ]
        ])
        let harness = LensHarness()
        let model = makeModel(
            source: .documentScan,
            destination: .newNote(title: "", folderPath: "Finance"),
            harness: harness,
            ocr: ocr
        )

        let pageOne = makeTestImage(color: .systemRed)
        let pageTwo = makeTestImage(color: .systemBlue)
        model.appendPages([pageOne, pageTwo], from: .documentScan)
        await waitUntil { if case .ready = model.ocrState { true } else { false } }

        #expect(ocr.batchImageCounts == [2])
        #expect(model.suggestedTitle == "Invoice #1042")
        #expect(model.destination == .newNote(title: "Invoice #1042", folderPath: "Finance"))
        #expect(model.editableText == "Invoice #1042\n\nTotal: $48.00")

        // Appending a 3rd page runs Vision ONLY on the 1 new image.
        model.appendPages([makeTestImage(color: .systemGreen)], from: .photoLibrary)
        await waitUntil { model.editableText.contains("Thank you") }
        #expect(ocr.batchImageCounts == [2, 1])
        #expect(model.pages.count == 3)

        // Reordering uses cached pages without calling OCR again.
        model.movePage(fromOffsets: IndexSet(integer: 2), toOffset: 0)
        #expect(ocr.batchImageCounts == [2, 1])
        #expect(model.editableText.hasPrefix("Thank you"))
        #expect(model.suggestedTitle == "Thank you")

        // Deleting a page updates selection and removes its OCR without re-running OCR.
        let removedId = model.pages[0].id
        model.selectedPageId = removedId
        model.removePage(id: removedId)
        #expect(ocr.batchImageCounts == [2, 1])
        #expect(model.pages.count == 2)
        #expect(model.selectedPageId == model.pages[0].id)
        #expect(!model.editableText.contains("Thank you"))

        // Retake all resets pages, cache, OCR, and editable text.
        model.retakeAll()
        #expect(model.pages.isEmpty)
        #expect(model.ocrState == .idle)
        #expect(model.editableText.isEmpty)
        #expect(!model.canSave)
    }

    @Test("Invalid zero-size images are rejected and maxPages cap is enforced")
    func pageInputValidationAndCap() {
        let model = makeModel(source: .photoLibrary, harness: LensHarness(), ocr: StubLensOCR(pagesByBatch: []))
        model.appendPages([UIImage()])
        #expect(model.pages.isEmpty)
        #expect(!model.hasEverCapturedPages)

        let batch = (0..<(LensViewModel.maxPages + 15)).map { _ in makeTestImage(color: .gray) }
        model.appendPages(batch)
        #expect(model.pages.count == LensViewModel.maxPages)
        #expect(model.remainingPageCapacity == 0)
    }

    // MARK: - Empty OCR guard & user edits

    @Test("Empty OCR text disables save in ocrText mode until user types text, while image/PDF remain enabled")
    func emptyOCRGuardInTextMode() async {
        let ocr = StubLensOCR(pagesByBatch: [[LensOCRPage(pageIndex: 0, lines: [], fullText: "")]])
        let harness = LensHarness()
        let model = makeModel(source: .documentScan, destination: .inbox, harness: harness, ocr: ocr)
        model.appendPages([makeTestImage(color: .white)])
        await waitUntil { if case .ready = model.ocrState { true } else { false } }

        #expect(model.ocrFoundNoText)
        #expect(model.canSave) // searchablePDF is allowed even without text

        model.outputMode = .images
        #expect(model.canSave)

        model.outputMode = .documentAndText
        #expect(model.canSave)

        model.outputMode = .ocrText
        #expect(!model.canSave)

        model.editableText = "   \n  "
        #expect(!model.canSave)

        model.editableText = "Hand-typed receipt summary"
        #expect(model.canSave)

        let receipt = await model.save()
        #expect(receipt?.destination == .inbox)
        #expect(harness.inbox.texts.map(\.text) == ["Hand-typed receipt summary"])
    }

    @Test("User edits to editableText and new note title are preserved across later OCR completions")
    func userEditsArePreserved() async {
        let gate = AsyncGate()
        let ocr = StubLensOCR(
            pagesByBatch: [[LensOCRPage(pageIndex: 0, lines: [ocrLine("Auto Title")], fullText: "Auto body")]],
            gate: gate
        )
        let model = makeModel(
            source: .documentScan,
            destination: .newNote(title: "", folderPath: nil),
            harness: LensHarness(),
            ocr: ocr
        )
        model.appendPages([makeTestImage(color: .systemTeal)])
        model.editableText = "My manual text"
        model.destination = .newNote(title: "My Custom Title", folderPath: nil)

        gate.open()
        await waitUntil { if case .ready = model.ocrState { true } else { false } }

        #expect(model.editableText == "My manual text")
        #expect(model.destination == .newNote(title: "My Custom Title", folderPath: nil))
    }

    // MARK: - Save progress, real PDF embedding, and error handling

    @Test("Save builds a real searchable PDF with invisible OCR text layer and persists via LensSavePipeline")
    func saveSearchablePDFAndDocumentWithText() async throws {
        let ocr = StubLensOCR(pagesByBatch: [[
            LensOCRPage(pageIndex: 0, lines: [ocrLine("Quarterly Budget 2099")], fullText: "Quarterly Budget 2099")
        ]])
        let harness = LensHarness()
        let model = makeModel(
            source: .documentScan,
            destination: .currentNote(id: "cur-1", title: "Current"),
            harness: harness,
            ocr: ocr
        )
        model.appendPages([makeTestImage(color: .white)])
        await waitUntil { if case .ready = model.ocrState { true } else { false } }

        model.outputMode = .documentAndText
        model.editableText = "Quarterly Budget 2099\n\nApproved by finance."
        let receipt = await model.save()

        #expect(receipt != nil)
        #expect(receipt?.captureReceipt.kind == .note)
        #expect(harness.live?.uploads.count == 1)
        #expect(harness.live?.uploads.first?.mimeType == "application/pdf")
        #expect(harness.live?.inserted.map(\.kind) == ["file", "paragraph", "paragraph"])
        #expect(harness.syncs == 1)
        #expect(harness.reindexes == 1)
        #expect(model.saveState == .saved)
    }

    @Test("Save exposes buildingPDF and saving states, blocks re-entrant saves, and surfaces failures")
    func saveProgressSingleFlightAndFailures() async {
        let pdfGate = AsyncGate()
        let saveGate = AsyncGate()
        let recordedCalls = Mutex(0)
        let model = LensViewModel(
            request: LensLaunchRequest(initialSource: .documentScan, defaultDestination: .inbox),
            saveAction: { _, _ in
                recordedCalls.withLock { $0 += 1 }
                await saveGate.wait()
                return .failure(ErrorMapping.lensInboxCaptureFailed)
            },
            recognizer: StubLensOCR(pagesByBatch: [[LensOCRPage(pageIndex: 0, lines: [], fullText: "")]]),
            pdfBuilder: { _, _ in
                await pdfGate.wait()
                return Data([0x25, 0x50, 0x44, 0x46])
            }
        )
        model.appendPages([makeTestImage(color: .systemOrange)])
        await waitUntil { if case .ready = model.ocrState { true } else { false } }

        let firstSave = Task { await model.save() }
        await waitUntil { model.saveState == .buildingPDF }
        #expect(!model.canSave)

        // Second concurrent save and page mutation during busy state are ignored.
        let duplicate = await model.save()
        #expect(duplicate == nil)
        model.removePage(id: model.pages[0].id)
        #expect(model.pages.count == 1)

        pdfGate.open()
        await waitUntil { model.saveState == .saving }

        saveGate.open()
        let result = await firstSave.value
        #expect(result == nil)
        #expect(recordedCalls.withLock { $0 } == 1)
        #expect(model.saveState == .failed(ErrorMapping.lensInboxCaptureFailed))

        model.dismissSaveFailure()
        #expect(model.saveState == .idle)
    }

    @Test("PDF build failure and OCR failure map to actionable errors and retry recovers")
    func pdfAndOCRFailuresRecover() async {
        let failingOCR = StubLensOCR(pagesByBatch: [[
            LensOCRPage(pageIndex: 0, lines: [ocrLine("Recovered")], fullText: "Recovered")
        ]], failFirstCall: true)
        let model = LensViewModel(
            request: LensLaunchRequest(initialSource: .documentScan, defaultDestination: .inbox),
            saveAction: { _, _ in
                .success(LensReceipt(destination: .inbox, targetId: "i1", attachmentIds: [], message: "ok"))
            },
            recognizer: failingOCR,
            pdfBuilder: { _, _ in nil }
        )
        model.appendPages([makeTestImage(color: .systemIndigo)])
        await waitUntil { if case .failed = model.ocrState { true } else { false } }
        #expect(model.ocrState == .failed(ErrorMapping.lensOCRFailed))

        model.retryOCR()
        await waitUntil { if case .ready = model.ocrState { true } else { false } }
        #expect(model.editableText == "Recovered")

        let failedSave = await model.save()
        #expect(failedSave == nil)
        #expect(model.saveState == .failed(ErrorMapping.lensPDFBuildFailed))
    }

    // MARK: - Cancel-on-empty & Info.plist contract

    @Test("Cancel on empty initial capture dismisses sheet cleanly with zero vault writes")
    func cancelOnEmptyBehavior() {
        let harness = LensHarness()
        let scanModel = makeModel(source: .documentScan, harness: harness)
        scanModel.handleInitialCaptureCancelled()
        #expect(scanModel.shouldDismissOnEmptyCancel)
        #expect(harness.syncs == 0)
        #expect(harness.inbox.files.isEmpty)

        // Choose source stays on chooser instead of dismissing.
        let chooseModel = makeModel(source: .chooseSource, harness: harness)
        chooseModel.handleInitialCaptureCancelled()
        #expect(!chooseModel.shouldDismissOnEmptyCancel)

        // After capturing and retaking all, empty state returns to chooser rather than auto-dismissing.
        let afterCapture = makeModel(source: .documentScan, harness: harness)
        afterCapture.appendPages([makeTestImage(color: .systemMint)])
        afterCapture.retakeAll()
        afterCapture.handleInitialCaptureCancelled()
        #expect(!afterCapture.shouldDismissOnEmptyCancel)
    }

    @Test("Info.plist camera usage description covers document and text scanning using neutral device copy")
    func infoPlistCameraUsageDescription() throws {
        let description = try #require(
            Bundle(for: LensViewModelTestsBundleAnchor.self).object(forInfoDictionaryKey: "NSCameraUsageDescription")
                as? String
                ?? Bundle.main.object(forInfoDictionaryKey: "NSCameraUsageDescription") as? String
        )
        let lowered = description.lowercased()
        #expect(lowered.contains("scan documents"))
        #expect(lowered.contains("text"))
        #expect(lowered.contains("this device"))
        #expect(!lowered.contains("iphone"))
        #expect(!lowered.contains("ipad"))
    }
}

private final class LensViewModelTestsBundleAnchor {}

// MARK: - Test helpers

@MainActor
func makeModel(
    source: LensCaptureSource,
    destination: LensDestination = .inbox,
    harness: LensHarness,
    ocr: any LensTextRecognizing = StubLensOCR(pagesByBatch: [])
) -> LensViewModel {
    let currentNote: (id: String, title: String)? = if case let .currentNote(id, title) = destination {
        (id, title)
    } else {
        nil
    }
    return LensViewModel(
        request: LensLaunchRequest(
            initialSource: source,
            defaultDestination: destination,
            currentNote: currentNote
        ),
        pipeline: harness.pipeline,
        recognizer: ocr
    )
}

func makeTestImage(color: UIColor, size: CGSize = CGSize(width: 240, height: 320)) -> UIImage {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.opaque = true
    return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
        color.setFill()
        ctx.fill(CGRect(origin: .zero, size: size))
    }
}

func ocrLine(_ text: String) -> LensOCRLine {
    LensOCRLine(text: text, boundingBox: CGRect(x: 0.1, y: 0.7, width: 0.8, height: 0.08))
}

@MainActor
func waitUntil(timeoutIterations: Int = 200, condition: () -> Bool) async {
    for _ in 0..<timeoutIterations {
        if condition() { return }
        await Task.yield()
        try? await Task.sleep(for: .milliseconds(5))
    }
}

final class AsyncGate: @unchecked Sendable {
    private let state = Mutex<(opened: Bool, waiters: [CheckedContinuation<Void, Never>])>((false, []))

    func wait() async {
        await withCheckedContinuation { continuation in
            let alreadyOpen: Bool = state.withLock { box in
                if box.opened { return true }
                box.waiters.append(continuation)
                return false
            }
            if alreadyOpen { continuation.resume() }
        }
    }

    func open() {
        let waiters: [CheckedContinuation<Void, Never>] = state.withLock { box in
            box.opened = true
            let pending = box.waiters
            box.waiters.removeAll()
            return pending
        }
        waiters.forEach { $0.resume() }
    }
}

final class StubLensOCR: LensTextRecognizing, @unchecked Sendable {
    private struct State {
        var batches: [[LensOCRPage]]
        var batchImageCounts: [Int] = []
        var startedBatchCounts: [Int] = []
        var failFirstCall: Bool
    }

    private let state: Mutex<State>
    private let gate: AsyncGate?
    private let lateProgress: AsyncGate?

    /// `lateProgress` delivers one extra final progress callback after the batch
    /// has returned, once the gate opens, to model a late Vision progress hop.
    init(
        pagesByBatch: [[LensOCRPage]],
        failFirstCall: Bool = false,
        gate: AsyncGate? = nil,
        lateProgress: AsyncGate? = nil
    ) {
        state = Mutex(State(batches: pagesByBatch, failFirstCall: failFirstCall))
        self.gate = gate
        self.lateProgress = lateProgress
    }

    var batchImageCounts: [Int] { state.withLock { $0.batchImageCounts } }
    /// Batches Vision was asked to start, including ones cancelled before finishing.
    var startedBatchCounts: [Int] { state.withLock { $0.startedBatchCounts } }

    func recognize(image: UIImage) async throws -> LensOCRPage {
        let doc = try await recognize(images: [image], onProgress: nil)
        return doc.pages.first ?? LensOCRPage(pageIndex: 0, lines: [], fullText: "")
    }

    func recognize(
        images: [UIImage],
        onProgress: (@Sendable (Int, Int) -> Void)?
    ) async throws -> LensOCRDocument {
        state.withLock { $0.startedBatchCounts.append(images.count) }
        if let gate { await gate.wait() }
        try Task.checkCancellation()
        let nextPages: [LensOCRPage] = try state.withLock { box in
            box.batchImageCounts.append(images.count)
            if box.failFirstCall {
                box.failFirstCall = false
                throw LensOCRError.recognitionFailed
            }
            return box.batches.isEmpty ? [] : box.batches.removeFirst()
        }
        for index in 0..<images.count {
            onProgress?(index + 1, images.count)
        }
        if let lateProgress, let onProgress {
            let total = images.count
            Task.detached {
                await lateProgress.wait()
                onProgress(total, total)
            }
        }
        return LensOCRDocument(pages: nextPages)
    }

    func recognize(pdfAt _: URL, maxPages _: Int?) async throws -> [LensOCRPage] { [] }
}
