import Observation
import SwiftUI
import UIKit
import VisionKit

/// Camera and hardware readiness for `LiveTextScannerSheet`.
/// `.restricted` (MDM / Screen Time, no Settings link) stays strictly separate
/// from `.denied` (user denied, Settings link), matching `Camera.swift`.
enum LiveTextAvailabilityState: Equatable, Sendable {
    case ready, unsupported, denied, restricted
}

/// Hardware and permission probe for `DataScannerViewController`.
/// Injected in tests because simulators lack camera hardware and `.restricted`.
@MainActor
protocol LiveTextScanningAvailability {
    var isDeviceSupported: Bool { get }
    var isScannerAvailable: Bool { get }
    func authorizationStatus() -> CaptureAuthorizationStatus
    func requestCameraAccess() async -> Bool
}

@MainActor
struct SystemLiveTextScanningAvailability: LiveTextScanningAvailability {
    private let authorization: any CaptureAuthorizing

    init(authorization: any CaptureAuthorizing = SystemCaptureAuthorization()) {
        self.authorization = authorization
    }

    var isDeviceSupported: Bool { DataScannerViewController.isSupported }
    var isScannerAvailable: Bool { DataScannerViewController.isAvailable }
    func authorizationStatus() -> CaptureAuthorizationStatus { authorization.status() }
    func requestCameraAccess() async -> Bool { await authorization.requestAccess() }
}

/// State machine backing `LiveTextScannerSheet`: availability checks, live
/// frame text updates, continuous capture/append buffering, clear, and insert.
@MainActor
@Observable
final class LiveTextScannerModel {
    private let availability: any LiveTextScanningAvailability
    private(set) var availabilityState: LiveTextAvailabilityState
    private(set) var liveText = ""
    var bufferedText = ""
    private(set) var captureCount = 0
    private(set) var scannerFailed = false

    init(availability: any LiveTextScanningAvailability = SystemLiveTextScanningAvailability()) {
        self.availability = availability
        availabilityState = Self.resolveState(from: availability)
    }

    var canCaptureLiveText: Bool { !liveText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    var hasBufferedText: Bool { !bufferedText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    var hasInsertableText: Bool { hasBufferedText || canCaptureLiveText }

    /// Re-evaluates camera support and authorization. When `requestIfNotDetermined`
    /// is true and status is `.notDetermined`, asks for access and re-reads
    /// `authorizationStatus` (never mapping the `Bool`, so `.restricted` stays
    /// distinct from `.denied`).
    func refreshAvailability(requestIfNotDetermined: Bool = false) async {
        guard availability.isDeviceSupported else { availabilityState = .unsupported; return }
        if requestIfNotDetermined, availability.authorizationStatus() == .notDetermined {
            _ = await availability.requestCameraAccess()
        }
        availabilityState = Self.resolveState(from: availability)
    }

    func updateLiveRecognizedLines(_ lines: [String]) {
        liveText = lines.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }.joined(separator: "\n")
    }

    @discardableResult
    func captureCurrentLiveText() -> Bool { appendText(liveText) }

    @discardableResult
    func appendText(_ text: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        let existing = bufferedText.trimmingCharacters(in: .whitespacesAndNewlines)
        let formatted = LensTextFormatter.format(existing.isEmpty ? trimmed : "\(existing)\n\n\(trimmed)")
        guard !formatted.isEmpty else { return false }
        bufferedText = formatted.plainText
        captureCount += 1
        Log.capture.info("live text captured", .count(captureCount))
        return true
    }

    func clearBuffer() {
        bufferedText = ""
        captureCount = 0
    }

    /// Formats the editable buffer when non-empty, or falls back to the current
    /// live frame for single-tap insertion.
    func buildScannedText() -> LensScannedText? {
        let result = LensTextFormatter.format(hasBufferedText ? bufferedText : liveText)
        guard !result.isEmpty else { return nil }
        Log.capture.info("live text scan completed", .count(result.paragraphs.count))
        return result
    }

    func reportScannerFailure() {
        scannerFailed = true
        liveText = ""
        Log.capture.error("live text scanner unavailable")
    }

    private static func resolveState(from availability: any LiveTextScanningAvailability) -> LiveTextAvailabilityState {
        guard availability.isDeviceSupported else { return .unsupported }
        switch availability.authorizationStatus() {
        case .restricted: return .restricted
        case .denied, .unrecognized: return .denied
        case .authorized: return availability.isScannerAvailable ? .ready : .unsupported
        case .notDetermined: return .ready
        }
    }
}

/// `UIViewControllerRepresentable` wrapping VisionKit's `DataScannerViewController`.
struct LiveTextScannerView: UIViewControllerRepresentable {
    let onLiveLines: ([String]) -> Void
    let onTapText: (String) -> Void
    let onUnavailable: () -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let controller = DataScannerViewController(
            recognizedDataTypes: [.text()], qualityLevel: .accurate,
            recognizesMultipleItems: true, isHighFrameRateTrackingEnabled: false,
            isPinchToZoomEnabled: true, isGuidanceEnabled: true, isHighlightingEnabled: true
        )
        controller.delegate = context.coordinator
        context.coordinator.startIfAvailable(controller)
        return controller
    }

    func updateUIViewController(_: DataScannerViewController, context _: Context) {}
    static func dismantleUIViewController(_ uiViewController: DataScannerViewController, coordinator _: Coordinator) {
        uiViewController.stopScanning()
    }
    func makeCoordinator() -> Coordinator { Coordinator(self) }

    @MainActor
    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        private struct RecognizedLine { let yPos: CGFloat; let xPos: CGFloat; let text: String }
        private let parent: LiveTextScannerView
        init(_ parent: LiveTextScannerView) { self.parent = parent }

        func startIfAvailable(_ controller: DataScannerViewController) {
            guard DataScannerViewController.isSupported, DataScannerViewController.isAvailable else {
                parent.onUnavailable()
                return
            }
            do { try controller.startScanning() } catch {
                Log.capture.error("live text scanner failed to start")
                parent.onUnavailable()
            }
        }

        func dataScanner(_: DataScannerViewController, didAdd _: [RecognizedItem], allItems: [RecognizedItem]) {
            emit(allItems)
        }
        func dataScanner(_: DataScannerViewController, didUpdate _: [RecognizedItem], allItems: [RecognizedItem]) {
            emit(allItems)
        }
        func dataScanner(_: DataScannerViewController, didRemove _: [RecognizedItem], allItems: [RecognizedItem]) {
            emit(allItems)
        }
        func dataScanner(_: DataScannerViewController, didTapOn item: RecognizedItem) {
            if case let .text(recognized) = item { parent.onTapText(recognized.transcript) }
        }
        func dataScanner(
            _: DataScannerViewController,
            becameUnavailableWithError _: DataScannerViewController.ScanningUnavailable
        ) { parent.onUnavailable() }

        private func emit(_ items: [RecognizedItem]) {
            let lines: [RecognizedLine] = items.compactMap { item in
                guard case let .text(rec) = item else { return nil }
                return RecognizedLine(yPos: rec.bounds.topLeft.y, xPos: rec.bounds.topLeft.x, text: rec.transcript)
            }
            let sorted = lines.sorted { abs($0.yPos - $1.yPos) > 10 ? $0.yPos < $1.yPos : $0.xPos < $1.xPos }
            parent.onLiveLines(sorted.map(\.text))
        }
    }
}

/// Reusable Scan Text sheet with live viewfinder, editable preview tray,
/// continuous capture/append, and distinct unsupported/denied/restricted states.
struct LiveTextScannerSheet: View {
    let onComplete: (LensScannedText) -> Void
    let onChoosePhotoForOCR: (() -> Void)?
    let onCancel: (() -> Void)?

    @State private var model: LiveTextScannerModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    init(
        availability: any LiveTextScanningAvailability = SystemLiveTextScanningAvailability(),
        model: LiveTextScannerModel? = nil,
        onChoosePhotoForOCR: (() -> Void)? = nil,
        onCancel: (() -> Void)? = nil,
        onComplete: @escaping (LensScannedText) -> Void
    ) {
        _model = State(initialValue: model ?? LiveTextScannerModel(availability: availability))
        self.onChoosePhotoForOCR = onChoosePhotoForOCR
        self.onCancel = onCancel
        self.onComplete = onComplete
    }

    var body: some View {
        NavigationStack {
            content
                .navigationTitle("Scan text")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { cancel() } }
                    if model.availabilityState == .ready, model.hasBufferedText {
                        ToolbarItem(placement: .topBarTrailing) { Button("Clear") { clear() } }
                    }
                }
        }
        .task { await model.refreshAvailability(requestIfNotDetermined: true) }
        .calmAnimation(.fast, value: model.availabilityState)
        .calmAnimation(.fast, value: model.hasBufferedText)
    }

    @ViewBuilder
    private var content: some View {
        switch model.availabilityState {
        case .ready: readyContent
        case .unsupported:
            fallbackNotice(
                symbol: "text.viewfinder", title: "Live text scanning is unavailable",
                detail: "Live camera text scanning is not supported on this \(ThisDevice.noun). "
                    + "You can still choose a photo for text recognition or enter text directly."
            )
        case .denied:
            fallbackNotice(
                symbol: "camera", title: "Memry does not have camera access.",
                detail: "Allow camera access in Settings to scan text with this \(ThisDevice.noun).",
                showSettings: true
            )
        case .restricted:
            fallbackNotice(
                symbol: "hand.raised", title: "Camera access is restricted on this \(ThisDevice.noun).",
                detail: "A device profile or Screen Time rule controls camera access, "
                    + "so you cannot turn it on yourself."
            )
        }
    }

    private var readyContent: some View {
        VStack(spacing: 0) {
            if model.scannerFailed, model.hasBufferedText {
                ScrollView {
                    ErrorNotice(error: Self.scannerStoppedError, code: nil)
                        .padding(Tokens.Space.inset)
                        .measuredColumn(Tokens.Size.reading)
                }
            } else if model.scannerFailed {
                fallbackNotice(
                    symbol: "exclamationmark.triangle", title: "The camera scanner could not start.",
                    detail: "Close and reopen Scan text, or choose a photo for text recognition instead."
                )
            } else {
                LiveTextScannerView(
                    onLiveLines: { model.updateLiveRecognizedLines($0) },
                    onTapText: { capture($0) },
                    onUnavailable: { model.reportScannerFailure() }
                )
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Tokens.Canvas.surface.color)
            }
            if !model.scannerFailed || model.hasBufferedText { previewTray }
        }
        .background(Tokens.Canvas.background.color)
    }

    private static let scannerStoppedError = UserFacingError(
        code: "lens.scannerStopped",
        title: "The camera scanner stopped.",
        guidance: "Your captured text is safe below. You can edit and insert it now.",
        recourse: .retry,
        isUserVisible: true
    )

    private var previewTray: some View {
        let headerLayout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Tokens.Space.tight))
            : AnyLayout(HStackLayout(spacing: Tokens.Space.small))
        return VStack(alignment: .leading, spacing: Tokens.Space.medium) {
            headerLayout {
                Text(model.hasBufferedText ? "Captured text" : "Live preview")
                    .font(Tokens.Typography.caption.font).foregroundStyle(Tokens.Text.secondary.color)
                if !dynamicTypeSize.isAccessibilitySize { Spacer(minLength: 0) }
                if model.captureCount > 0 {
                    Text(model.captureCount == 1 ? "1 capture" : "\(model.captureCount) captures")
                        .font(Tokens.Typography.technicalCaption.font).foregroundStyle(Tokens.Text.tertiary.color)
                }
            }
            trayEditor
            actionRow
        }
        .padding(Tokens.Space.inset).measuredColumn(Tokens.Size.reading)
        .background(Tokens.Canvas.background.color)
        .overlay(alignment: .top) { Rectangle().fill(Tokens.Line.border.color).frame(height: Tokens.Size.hairline) }
    }

    @ViewBuilder
    private var trayEditor: some View {
        if model.hasBufferedText {
            VStack(alignment: .leading, spacing: Tokens.Space.small) {
                trayBox {
                    TextEditor(text: $model.bufferedText)
                        .font(Tokens.Typography.body.font).foregroundStyle(Tokens.Text.primary.color)
                        .scrollContentBackground(.hidden).padding(Tokens.Space.small)
                        .frame(minHeight: 88, maxHeight: 160).accessibilityLabel("Scanned text")
                }
                if model.canCaptureLiveText {
                    Text(model.liveText).font(Tokens.Typography.caption.font)
                        .foregroundStyle(Tokens.Text.secondary.color).lineLimit(2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        } else if model.canCaptureLiveText {
            trayBox {
                ScrollView {
                    Text(model.liveText).font(Tokens.Typography.body.font)
                        .foregroundStyle(Tokens.Text.primary.color).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(Tokens.Space.small)
                }
                .frame(minHeight: 72, maxHeight: 132)
            }
        } else {
            Text("Point the camera at text to scan.").font(Tokens.Typography.supporting.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, Tokens.Space.small)
        }
    }

    private func trayBox<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        content()
            .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: Tokens.Radius.control))
            .overlay {
                RoundedRectangle(cornerRadius: Tokens.Radius.control)
                    .stroke(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline)
            }
    }

    private var actionRow: some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: Tokens.Space.small))
            : AnyLayout(HStackLayout(spacing: Tokens.Space.medium))
        return layout {
            Button(model.hasBufferedText ? "Append" : "Capture") { capture(model.liveText) }
                .memrySecondaryAction().disabled(!model.canCaptureLiveText)
            Button("Insert") { insertText() }
                .memryPrimaryAction().disabled(!model.hasInsertableText)
        }
    }

    private func fallbackNotice(
        symbol: String, title: String, detail: String, showSettings: Bool = false
    ) -> some View {
        NoticeScreen(symbol: symbol, title: title, detail: detail) {
            if showSettings {
                Button("Open Settings") { openSettings() }.memryPrimaryAction()
                if let onChoosePhotoForOCR {
                    Button("Choose photo for OCR") { dismiss(); onChoosePhotoForOCR() }.memrySecondaryAction()
                }
            } else if let onChoosePhotoForOCR {
                Button("Choose photo for OCR") { dismiss(); onChoosePhotoForOCR() }.memryPrimaryAction()
                Button("Close") { cancel() }.memrySecondaryAction()
            } else {
                Button("Close") { cancel() }.memryPrimaryAction()
            }
        }
    }

    private func capture(_ text: String) {
        if model.appendText(text) { UIAccessibility.post(notification: .announcement, argument: "Text captured") }
    }
    private func clear() {
        model.clearBuffer()
        UIAccessibility.post(notification: .announcement, argument: "Captured text cleared")
    }
    private func insertText() {
        guard let result = model.buildScannedText() else { return }
        onComplete(result)
        dismiss()
    }
    private func cancel() { onCancel?(); dismiss() }
    private func openSettings() { if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) } }
}
