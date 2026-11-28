import SwiftUI
import UIKit
import VisionKit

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

    func updateUIViewController(_: DataScannerViewController, context: Context) {
        context.coordinator.parent = self
    }

    static func dismantleUIViewController(_ uiViewController: DataScannerViewController, coordinator: Coordinator) {
        coordinator.cancelPendingUnavailable()
        uiViewController.delegate = nil
        uiViewController.stopScanning()
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    @MainActor
    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var parent: LiveTextScannerView
        private var unavailableTask: Task<Void, Never>?

        init(_ parent: LiveTextScannerView) { self.parent = parent }

        func startIfAvailable(_ controller: DataScannerViewController) {
            guard DataScannerViewController.isSupported, DataScannerViewController.isAvailable else {
                notifyUnavailableDeferred()
                return
            }
            do { try controller.startScanning() } catch {
                Log.capture.error("live text scanner failed to start")
                notifyUnavailableDeferred()
            }
        }

        func cancelPendingUnavailable() {
            unavailableTask?.cancel()
            unavailableTask = nil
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

        private func notifyUnavailableDeferred() {
            unavailableTask?.cancel()
            unavailableTask = Task { @MainActor [weak self] in
                guard let self, !Task.isCancelled else { return }
                self.parent.onUnavailable()
            }
        }

        private func emit(_ items: [RecognizedItem]) {
            let lines: [LiveTextPositionedLine] = items.compactMap { item in
                guard case let .text(rec) = item else { return nil }
                return LiveTextPositionedLine(
                    yPos: rec.bounds.topLeft.y,
                    xPos: rec.bounds.topLeft.x,
                    text: rec.transcript
                )
            }
            parent.onLiveLines(LiveTextScannerModel.orderRecognizedLines(lines))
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
    @FocusState private var isEditorFocused: Bool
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
                    if model.availabilityState == .ready, model.isEditingBuffer {
                        ToolbarItem(placement: .topBarTrailing) { Button("Clear") { clear() } }
                    }
                    if isEditorFocused {
                        ToolbarItemGroup(placement: .keyboard) {
                            Spacer()
                            Button("Done") { isEditorFocused = false }
                        }
                    }
                }
        }
        .task { await model.refreshAvailability(requestIfNotDetermined: true) }
        .task { await model.watchAppDidBecomeActive() }
        .calmAnimation(.fast, value: model.availabilityState)
        .calmAnimation(.fast, value: model.isEditingBuffer)
    }

    @ViewBuilder
    private var content: some View {
        switch model.availabilityState {
        case .checking:
            ProgressView { Text("Checking camera access") }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Tokens.Canvas.background.color)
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
            if model.scannerFailed, model.isEditingBuffer {
                ScrollView {
                    ErrorNotice(error: Self.scannerStoppedError, code: nil)
                        .padding(Tokens.Space.inset)
                        .measuredColumn(Tokens.Size.reading)
                }
                .scrollDismissesKeyboard(.interactively)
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
            if !model.scannerFailed || model.isEditingBuffer { previewTray }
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
                Text(model.isEditingBuffer ? "Captured text" : "Live preview")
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
        if model.isEditingBuffer {
            VStack(alignment: .leading, spacing: Tokens.Space.small) {
                trayBox {
                    TextEditor(text: $model.bufferedText)
                        .focused($isEditorFocused)
                        .scrollDismissesKeyboard(.interactively)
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
        isEditorFocused = false
        model.clearBuffer()
        UIAccessibility.post(notification: .announcement, argument: "Captured text cleared")
    }
    private func insertText() {
        guard let result = model.buildScannedText() else { return }
        isEditorFocused = false
        onComplete(result)
        dismiss()
    }
    private func cancel() { onCancel?(); dismiss() }
    private func openSettings() { if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) } }
}
