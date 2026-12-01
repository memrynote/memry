import Foundation
import ImageIO
import MemryCore
import Synchronization
import Testing
import UIKit

@testable import Memry

@Suite("LensReviewSafety", .serialized)
@MainActor
struct LensReviewSafetyTests {
    @Test("A second save after a successful save returns nil and never calls the pipeline again")
    func saveRunsOnceAfterSuccess() async {
        let calls = Mutex(0)
        let model = LensViewModel(
            request: LensLaunchRequest(initialSource: .photoLibrary, defaultDestination: .inbox),
            saveAction: { _, _ in
                calls.withLock { $0 += 1 }
                return .success(LensReceipt(destination: .inbox, targetId: "i1", attachmentIds: [], message: "ok"))
            },
            recognizer: StubLensOCR(pagesByBatch: [[LensOCRPage(pageIndex: 0, lines: [], fullText: "")]])
        )
        model.appendPages([makeTestImage(color: .systemPink)], from: .photoLibrary)
        await waitUntil { if case .ready = model.ocrState { true } else { false } }

        #expect(await model.save() != nil)
        #expect(!model.canSave)
        #expect(await model.save() == nil)
        #expect(calls.withLock { $0 } == 1)
    }

    @Test("Moving a page while OCR runs keeps the running batch and assembles text in the new order")
    func moveDoesNotRestartRunningOCR() async {
        let gate = AsyncGate()
        let ocr = StubLensOCR(
            pagesByBatch: [[
                LensOCRPage(pageIndex: 0, lines: [ocrLine("First")], fullText: "First"),
                LensOCRPage(pageIndex: 1, lines: [ocrLine("Second")], fullText: "Second")
            ]],
            gate: gate
        )
        let model = makeModel(source: .documentScan, harness: LensHarness(), ocr: ocr)
        model.appendPages([makeTestImage(color: .red), makeTestImage(color: .blue)])
        await waitUntil { ocr.startedBatchCounts == [2] }

        model.movePage(fromOffsets: IndexSet(integer: 1), toOffset: 0)
        gate.open()
        await waitUntil { if case .ready = model.ocrState { true } else { false } }

        #expect(ocr.startedBatchCounts == [2])
        #expect(model.editableText == "Second\n\nFirst")
    }

    @Test("A progress update that lands after OCR finished does not put the state back to running")
    func lateProgressDoesNotReopenOCR() async {
        let late = AsyncGate()
        let ocr = StubLensOCR(
            pagesByBatch: [[LensOCRPage(pageIndex: 0, lines: [ocrLine("Done")], fullText: "Done")]],
            lateProgress: late
        )
        let model = makeModel(source: .documentScan, harness: LensHarness(), ocr: ocr)
        model.appendPages([makeTestImage(color: .green)])
        await waitUntil { if case .ready = model.ocrState { true } else { false } }

        late.open()
        await waitUntil(timeoutIterations: 40) { model.ocrState.isRunning }
        #expect(!model.ocrState.isRunning)
        #expect(model.editableText == "Done")
    }

    @Test("Camera blocked on Add page keeps review and its pages; Cancel returns to review")
    func permissionBlockWithPagesNeverDiscardsPages() async {
        for status in [CaptureAuthorizationStatus.denied, .restricted] {
            let model = makeModel(source: .photoLibrary, harness: LensHarness(), ocr: StubLensOCR(pagesByBatch: []))
            let flow = LensFlowController(model: model, availability: FakeLensAvailability(status: status))
            model.appendPages((0..<3).map { _ in makeTestImage(color: .gray) }, from: .photoLibrary)
            model.editableText = "Edited"

            await flow.launch(.cameraPhoto)
            let expected: LensPermissionBlock = status == .denied ? .denied : .restricted
            #expect(flow.screen == .review)
            #expect(flow.reviewPermissionBlock == expected)
            #expect(flow.activeCapture == nil)

            #expect(flow.cancelPermissionBlock() == false)
            #expect(flow.screen == .review)
            #expect(flow.reviewPermissionBlock == nil)
            #expect(model.pages.count == 3)
            #expect(model.editableText == "Edited")
        }
    }

    @Test("Camera blocked with no pages shows the permission screen and its Cancel closes Lens")
    func permissionBlockWithoutPagesClosesSheet() async {
        let model = makeModel(source: .cameraPhoto, harness: LensHarness())
        let flow = LensFlowController(model: model, availability: FakeLensAvailability(status: .restricted))
        await flow.triggerInitialLaunchIfNeeded()
        #expect(flow.screen == .permission(.restricted))
        #expect(flow.reviewPermissionBlock == nil)
        #expect(flow.cancelPermissionBlock() == true)
    }

    @Test("Choose from Photos on the review permission sheet opens the picker only after the sheet closes")
    func choosePhotosFromReviewPermissionSheet() async {
        let model = makeModel(source: .photoLibrary, harness: LensHarness())
        let flow = LensFlowController(model: model, availability: FakeLensAvailability(status: .denied))
        model.appendPages([makeTestImage(color: .gray)], from: .photoLibrary)
        await flow.launch(.documentScan)

        flow.choosePhotosFromPermissionBlock()
        #expect(!flow.isPhotoPickerPresented)
        flow.permissionSheetDismissed()
        #expect(flow.isPhotoPickerPresented)
        #expect(model.pages.count == 1)
    }

    @Test("Edited text is kept when pages change, flagged stale, and update re-applies all page text")
    func staleEditedTextNoticeAndApply() async {
        let ocr = StubLensOCR(pagesByBatch: [
            [LensOCRPage(pageIndex: 0, lines: [ocrLine("Page one")], fullText: "Page one")],
            [LensOCRPage(pageIndex: 0, lines: [ocrLine("Page two")], fullText: "Page two")]
        ])
        let harness = LensHarness()
        let model = makeModel(source: .documentScan, destination: .inbox, harness: harness, ocr: ocr)
        model.appendPages([makeTestImage(color: .white)])
        await waitUntil { if case .ready = model.ocrState { true } else { false } }
        model.outputMode = .ocrText
        model.editableText = "Page one fixed"
        #expect(!model.isEditedTextStale)

        model.appendPages([makeTestImage(color: .white)])
        await waitUntil { model.isEditedTextStale }
        #expect(model.isEditedTextStale)
        #expect(model.editableText == "Page one fixed")

        model.applyAssembledOCRText()
        #expect(!model.isEditedTextStale)
        #expect(model.editableText == "Page one\n\nPage two")

        _ = await model.save()
        #expect(harness.inbox.texts.map(\.text) == ["Page one\n\nPage two"])
    }

    @Test("Removing every page one by one clears edited text so the next capture fills it from OCR")
    func removingAllPagesResetsEditedText() async {
        let ocr = StubLensOCR(pagesByBatch: [
            [LensOCRPage(pageIndex: 0, lines: [ocrLine("Old")], fullText: "Old")],
            [LensOCRPage(pageIndex: 0, lines: [ocrLine("New")], fullText: "New")]
        ])
        let model = makeModel(source: .documentScan, harness: LensHarness(), ocr: ocr)
        model.appendPages([makeTestImage(color: .white)])
        await waitUntil { if case .ready = model.ocrState { true } else { false } }
        model.editableText = "Old edited"

        model.removePage(id: model.pages[0].id)
        #expect(!model.isEditedTextStale)
        #expect(model.editableText.isEmpty)

        model.appendPages([makeTestImage(color: .white)])
        await waitUntil { if case .ready = model.ocrState { true } else { false } }
        #expect(!model.isEditedTextStale)
        #expect(model.editableText == "New")
    }

    @Test("Imported photo data decodes no larger than the OCR/PDF long edge, keeping EXIF orientation")
    func importedPhotosAreDownsampled() throws {
        // 4000x3000 pixels tagged EXIF orientation 6 (rotate 90 CW) display as 3000x4000 portrait.
        let pixels = try #require(makeTestImage(color: .orange, size: CGSize(width: 4000, height: 3000)).cgImage)
        let data = NSMutableData()
        let destination = try #require(CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil))
        let properties: [CFString: Any] = [
            kCGImagePropertyOrientation: 6,
            kCGImageDestinationLossyCompressionQuality: 0.5
        ]
        CGImageDestinationAddImage(destination, pixels, properties as CFDictionary)
        #expect(CGImageDestinationFinalize(destination))

        let image = try #require(LensImageImport.downsample(data as Data))
        #expect(image.size.height * image.scale == VisionLensOCR.maxPDFRenderLongEdge)
        #expect(image.size.height > image.size.width)

        let small = makeTestImage(color: .orange, size: CGSize(width: 300, height: 200))
        let smallData = try #require(small.pngData())
        let smallImage = try #require(LensImageImport.downsample(smallData))
        #expect(smallImage.size == CGSize(width: 300, height: 200))
    }
}

@MainActor
private struct FakeLensAvailability: LensCaptureAvailability {
    var status: CaptureAuthorizationStatus
    var isDocumentScannerSupported: Bool { true }
    var isCameraAvailable: Bool { true }
    func cameraAuthorizationStatus() -> CaptureAuthorizationStatus { status }
    func requestCameraAccess() async -> Bool { status == .authorized }
}
