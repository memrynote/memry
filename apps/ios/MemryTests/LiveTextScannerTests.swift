import SwiftUI
import Testing
import UIKit

@testable import Memry

@MainActor
private final class MockLiveTextAvailability: LiveTextScanningAvailability {
    var isDeviceSupported: Bool
    var isScannerAvailable: Bool
    var status: CaptureAuthorizationStatus
    var accessResult: Bool
    var statusAfterRequest: CaptureAuthorizationStatus?
    var availableAfterRequest: Bool?
    private(set) var requestCount = 0

    init(
        supported: Bool = true,
        available: Bool = true,
        status: CaptureAuthorizationStatus = .authorized,
        accessResult: Bool = true,
        statusAfterRequest: CaptureAuthorizationStatus? = nil,
        availableAfterRequest: Bool? = nil
    ) {
        isDeviceSupported = supported
        isScannerAvailable = available
        self.status = status
        self.accessResult = accessResult
        self.statusAfterRequest = statusAfterRequest
        self.availableAfterRequest = availableAfterRequest
    }

    func authorizationStatus() -> CaptureAuthorizationStatus { status }

    func requestCameraAccess() async -> Bool {
        requestCount += 1
        if let nextStatus = statusAfterRequest { status = nextStatus }
        if let nextAvailable = availableAfterRequest { isScannerAvailable = nextAvailable }
        return accessResult
    }
}

@MainActor
private final class MockCameraTextCaptureChecker: CameraTextCaptureChecking {
    var canPerform: Bool
    var status: CaptureAuthorizationStatus

    init(canPerform: Bool, status: CaptureAuthorizationStatus = .authorized) {
        self.canPerform = canPerform
        self.status = status
    }

    func canCaptureTextFromCamera(on _: UIResponder & UIKeyInput) -> Bool { canPerform }
    func cameraAuthorizationStatus() -> CaptureAuthorizationStatus { status }
}

private final class SpyTextView: UITextView {
    private(set) var captureInvocations = 0

    override func captureTextFromCamera(_ sender: Any?) {
        captureInvocations += 1
    }
}

@Suite("LiveTextScannerModel and CameraTextCapture")
@MainActor
struct LiveTextScannerTests {
    // MARK: - Availability states

    @Test("resolves all four availability states distinctly")
    func resolvesAllFourAvailabilityStates() {
        let ready = LiveTextScannerModel(
            availability: MockLiveTextAvailability(supported: true, available: true, status: .authorized)
        )
        #expect(ready.availabilityState == .ready)

        let unsupported = LiveTextScannerModel(
            availability: MockLiveTextAvailability(supported: false, available: false, status: .notDetermined)
        )
        #expect(unsupported.availabilityState == .unsupported)

        let denied = LiveTextScannerModel(
            availability: MockLiveTextAvailability(supported: true, available: false, status: .denied)
        )
        #expect(denied.availabilityState == .denied)

        let restricted = LiveTextScannerModel(
            availability: MockLiveTextAvailability(supported: true, available: false, status: .restricted)
        )
        #expect(restricted.availabilityState == .restricted)
        #expect(restricted.availabilityState != denied.availabilityState)
    }

    @Test("maps unrecognized status to denied and unavailable authorized hardware to unsupported")
    func mapsEdgeAvailabilityStates() {
        let unrecognized = LiveTextScannerModel(
            availability: MockLiveTextAvailability(supported: true, available: false, status: .unrecognized)
        )
        #expect(unrecognized.availabilityState == .denied)

        let hardwareBusy = LiveTextScannerModel(
            availability: MockLiveTextAvailability(supported: true, available: false, status: .authorized)
        )
        #expect(hardwareBusy.availabilityState == .unsupported)
    }

    @Test("permission prompt re-reads status so restricted never collapses into denied")
    func requestAccessPreservesRestrictedDistinctFromDenied() async {
        let restrictedProbe = MockLiveTextAvailability(
            supported: true,
            available: false,
            status: .notDetermined,
            accessResult: false,
            statusAfterRequest: .restricted,
            availableAfterRequest: false
        )
        let restrictedModel = LiveTextScannerModel(availability: restrictedProbe)
        await restrictedModel.refreshAvailability(requestIfNotDetermined: true)

        #expect(restrictedProbe.requestCount == 1)
        #expect(restrictedModel.availabilityState == .restricted)

        let deniedProbe = MockLiveTextAvailability(
            supported: true,
            available: false,
            status: .notDetermined,
            accessResult: false,
            statusAfterRequest: .denied,
            availableAfterRequest: false
        )
        let deniedModel = LiveTextScannerModel(availability: deniedProbe)
        await deniedModel.refreshAvailability(requestIfNotDetermined: true)

        #expect(deniedProbe.requestCount == 1)
        #expect(deniedModel.availabilityState == .denied)

        let grantedProbe = MockLiveTextAvailability(
            supported: true,
            available: false,
            status: .notDetermined,
            accessResult: true,
            statusAfterRequest: .authorized,
            availableAfterRequest: true
        )
        let grantedModel = LiveTextScannerModel(availability: grantedProbe)
        await grantedModel.refreshAvailability(requestIfNotDetermined: true)

        #expect(grantedProbe.requestCount == 1)
        #expect(grantedModel.availabilityState == .ready)
    }

    @Test("does not prompt camera access on unsupported devices")
    func unsupportedDeviceSkipsPermissionPrompt() async {
        let probe = MockLiveTextAvailability(supported: false, available: false, status: .notDetermined)
        let model = LiveTextScannerModel(availability: probe)

        await model.refreshAvailability(requestIfNotDetermined: true)

        #expect(probe.requestCount == 0)
        #expect(model.availabilityState == .unsupported)
    }

    // MARK: - Live recognition, capture, append, clear, insert

    @Test("updates live recognition and supports single-tap insert without buffering")
    func liveRecognitionAndSingleTapInsert() {
        let model = LiveTextScannerModel(availability: MockLiveTextAvailability())
        #expect(!model.canCaptureLiveText)
        #expect(!model.hasInsertableText)
        #expect(model.buildScannedText() == nil)

        model.updateLiveRecognizedLines(["  First line  ", "", "second line  "])
        #expect(model.liveText == "First line\nsecond line")
        #expect(model.canCaptureLiveText)
        #expect(!model.hasBufferedText)
        #expect(model.hasInsertableText)

        let result = model.buildScannedText()
        #expect(result == LensScannedText(
            plainText: "First line second line",
            paragraphs: ["First line second line"]
        ))
    }

    @Test("captures and appends multiple frames, respects manual edits, and clears cleanly")
    func captureAppendEditAndClear() {
        let model = LiveTextScannerModel(availability: MockLiveTextAvailability())
        #expect(!model.captureCurrentLiveText())
        #expect(model.captureCount == 0)

        model.updateLiveRecognizedLines(["Page one", "continues here."])
        #expect(model.captureCurrentLiveText())
        #expect(model.captureCount == 1)
        #expect(model.bufferedText == "Page one continues here.")

        model.updateLiveRecognizedLines(["- Buy coffee", "- Ship step 03"])
        #expect(model.captureCurrentLiveText())
        #expect(model.captureCount == 2)
        #expect(model.bufferedText == "Page one continues here.\n\n- Buy coffee\n- Ship step 03")

        // Moving the camera after buffering must not overwrite the editable buffer.
        model.updateLiveRecognizedLines(["Unrelated background sign"])
        model.bufferedText += "\n\nManual note."

        let result = model.buildScannedText()
        #expect(result?.paragraphs == [
            "Page one continues here.",
            "- Buy coffee",
            "- Ship step 03",
            "Manual note."
        ])

        model.clearBuffer()
        #expect(!model.hasBufferedText)
        #expect(model.captureCount == 0)
        #expect(model.liveText == "Unrelated background sign")
        #expect(model.hasInsertableText)
    }

    @Test("scanner failure clears stale live text while preserving buffered captures")
    func recordsScannerFailure() {
        let model = LiveTextScannerModel(availability: MockLiveTextAvailability())
        model.updateLiveRecognizedLines(["Captured before stop"])
        model.captureCurrentLiveText()
        model.updateLiveRecognizedLines(["Stale live frame"])
        #expect(!model.scannerFailed)

        model.reportScannerFailure()
        #expect(model.scannerFailed)
        #expect(model.liveText.isEmpty)
        #expect(!model.canCaptureLiveText)
        #expect(model.hasBufferedText)
        #expect(model.buildScannedText()?.plainText == "Captured before stop")
    }

    @Test("notDetermined starts in checking state and refreshAvailability clears prior scanner failure")
    func notDeterminedStartsCheckingAndResetsScannerFailure() async {
        let probe = MockLiveTextAvailability(
            supported: true,
            available: false,
            status: .notDetermined,
            accessResult: true,
            statusAfterRequest: .authorized,
            availableAfterRequest: true
        )
        let model = LiveTextScannerModel(availability: probe)
        #expect(model.availabilityState == .checking)

        model.reportScannerFailure()
        #expect(model.scannerFailed)

        await model.refreshAvailability(requestIfNotDetermined: true)
        #expect(model.availabilityState == .ready)
        #expect(!model.scannerFailed)
    }

    @Test("orderRecognizedLines satisfies strict weak ordering on 3-item tilted cycle across all permutations")
    func orderRecognizedLinesHandlesTiltedCycle() {
        let itemA = LiveTextPositionedLine(yPos: 0, xPos: 100, text: "A")
        let itemB = LiveTextPositionedLine(yPos: 8, xPos: 50, text: "B")
        let itemC = LiveTextPositionedLine(yPos: 16, xPos: 0, text: "C")

        let permutations: [[LiveTextPositionedLine]] = [
            [itemA, itemB, itemC],
            [itemA, itemC, itemB],
            [itemB, itemA, itemC],
            [itemB, itemC, itemA],
            [itemC, itemA, itemB],
            [itemC, itemB, itemA]
        ]

        for input in permutations {
            #expect(LiveTextScannerModel.orderRecognizedLines(input) == ["B", "A", "C"])
        }
    }

    @Test("returning from Settings via didBecomeActive refreshes denied state to ready without re-prompting")
    func didBecomeActiveRefreshesDeniedToReady() async {
        let probe = MockLiveTextAvailability(supported: true, available: false, status: .denied)
        let model = LiveTextScannerModel(availability: probe)
        #expect(model.availabilityState == .denied)

        let center = NotificationCenter()
        let watcher = Task { await model.watchAppDidBecomeActive(center) }
        await Task.yield()

        probe.status = .authorized
        probe.isScannerAvailable = true
        center.post(name: UIApplication.didBecomeActiveNotification, object: nil)
        for _ in 0..<10 where model.availabilityState != .ready {
            await Task.yield()
        }

        watcher.cancel()
        await watcher.value

        #expect(model.availabilityState == .ready)
        #expect(probe.requestCount == 0)
    }

    @Test("clearing bufferedText inside editor keeps editing mode active until explicit clearBuffer")
    func clearingBufferedTextKeepsEditingModeActive() {
        let model = LiveTextScannerModel(availability: MockLiveTextAvailability())
        #expect(!model.isEditingBuffer)

        model.updateLiveRecognizedLines(["Captured line"])
        #expect(model.captureCurrentLiveText())
        #expect(model.captureCount == 1)
        #expect(model.isEditingBuffer)

        // Simulates user selecting all and deleting text inside TextEditor.
        model.bufferedText = ""
        #expect(!model.hasBufferedText)
        #expect(model.captureCount == 1)
        #expect(model.isEditingBuffer)

        model.clearBuffer()
        #expect(model.captureCount == 0)
        #expect(!model.isEditingBuffer)
    }

    // MARK: - CameraTextCapture helper

    @Test("CameraTextCapture enforces permissions, builds edit menu action, and routes fallback")
    func cameraTextCaptureRoutingAndAction() {
        let textView = SpyTextView()

        let available = MockCameraTextCaptureChecker(canPerform: true, status: .authorized)
        #expect(CameraTextCapture.isAvailable(for: textView, checker: available))
        #expect(CameraTextCapture.preferredRoute(for: textView, multiBlock: false, checker: available)
            == .nativeCameraCapture)
        #expect(CameraTextCapture.preferredRoute(for: textView, multiBlock: true, checker: available)
            == .liveScannerSheet)
        #expect(CameraTextCapture.preferredRoute(for: nil, multiBlock: false, checker: available)
            == .liveScannerSheet)
        #expect(CameraTextCapture.editMenuAction(for: textView, checker: available) != nil)
        #expect(CameraTextCapture.trigger(on: textView, checker: available))
        #expect(textView.captureInvocations == 1)

        for blockedStatus in [CaptureAuthorizationStatus.restricted, .denied, .unrecognized] {
            let blocked = MockCameraTextCaptureChecker(canPerform: true, status: blockedStatus)
            #expect(!CameraTextCapture.isAvailable(for: textView, checker: blocked))
            #expect(CameraTextCapture.preferredRoute(for: textView, checker: blocked) == .liveScannerSheet)
            #expect(CameraTextCapture.editMenuAction(for: textView, checker: blocked) == nil)
            #expect(!CameraTextCapture.trigger(on: textView, checker: blocked))
        }
        #expect(textView.captureInvocations == 1)

        let unsupported = MockCameraTextCaptureChecker(canPerform: false, status: .authorized)
        #expect(!CameraTextCapture.isAvailable(for: textView, checker: unsupported))
        #expect(CameraTextCapture.preferredRoute(for: textView, checker: unsupported) == .liveScannerSheet)
        #expect(CameraTextCapture.editMenuAction(for: textView, checker: unsupported) == nil)
    }

    // MARK: - Simulator sheet rendering

    @Test("LiveTextScannerSheet renders cleanly on iOS Simulator across fallback and buffered states")
    func mountsCleanlyOnSimulator() throws {
        let size = CGSize(width: 393, height: 852)

        func verifyMount(_ view: some View, style: UIUserInterfaceStyle = .light) {
            let host = UIHostingController(rootView: view)
            host.overrideUserInterfaceStyle = style
            host.view.frame = CGRect(origin: .zero, size: size)
            host.view.layoutIfNeeded()
            #expect(host.view.bounds.size == size)
        }

        verifyMount(LiveTextScannerSheet(onChoosePhotoForOCR: {}, onComplete: { _ in }))
        verifyMount(LiveTextScannerSheet(onChoosePhotoForOCR: {}, onComplete: { _ in }), style: .dark)
        verifyMount(
            LiveTextScannerSheet(
                availability: MockLiveTextAvailability(supported: true, available: false, status: .denied),
                onChoosePhotoForOCR: {},
                onComplete: { _ in }
            )
        )
        verifyMount(
            LiveTextScannerSheet(
                availability: MockLiveTextAvailability(supported: true, available: false, status: .restricted),
                onChoosePhotoForOCR: {},
                onComplete: { _ in }
            )
        )

        let buffered = LiveTextScannerModel(availability: MockLiveTextAvailability())
        buffered.updateLiveRecognizedLines(["Captured paragraph"])
        buffered.captureCurrentLiveText()
        verifyMount(
            LiveTextScannerSheet(model: buffered, onChoosePhotoForOCR: {}, onComplete: { _ in })
                .environment(\.dynamicTypeSize, .accessibility5)
                .environment(\.layoutDirection, .rightToLeft)
        )

        // Checking state (notDetermined) and cleared-while-editing state mount cleanly.
        verifyMount(
            LiveTextScannerSheet(
                availability: MockLiveTextAvailability(supported: true, available: false, status: .notDetermined),
                onChoosePhotoForOCR: {},
                onComplete: { _ in }
            )
        )
        buffered.bufferedText = ""
        verifyMount(LiveTextScannerSheet(model: buffered, onChoosePhotoForOCR: {}, onComplete: { _ in }))
    }
}
