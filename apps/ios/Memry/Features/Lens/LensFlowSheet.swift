import MemryCore
import PhotosUI
import SwiftUI
import UIKit

// Lens step 05 (#5978). Top-level Lens capture and review sheet. Launches the
// requested capture source immediately, dismisses cleanly on cancel-with-zero-
// pages, falls back to `LensSourceChooserView` when hardware is unavailable
// (for example on Simulator), keeps `.restricted` distinct from `.denied`, and
// hands off to `LensReviewView` as soon as at least one page lands. Source and
// permission routing lives in `LensFlowController`.

struct LensFlowSheet: View {
    @State private var flow: LensFlowController
    private let folders: [FolderSummary]
    private let notes: [NoteSummary]
    private let onSaved: (LensReceipt) -> Void
    private let onCancel: (() -> Void)?

    @State private var pickedPhotoItems: [PhotosPickerItem] = []
    @State private var photoLoadError: UserFacingError?
    @State private var photoCancelCheckTask: Task<Void, Never>?

    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    private var model: LensViewModel { flow.model }

    init(
        request: LensLaunchRequest,
        pipeline: LensSavePipeline,
        folders: [FolderSummary] = [],
        notes: [NoteSummary] = [],
        recognizer: any LensTextRecognizing = VisionLensOCR(),
        availability: any LensCaptureAvailability = SystemLensCaptureAvailability(),
        onCancel: (() -> Void)? = nil,
        onSaved: @escaping (LensReceipt) -> Void
    ) {
        self.init(
            model: LensViewModel(request: request, pipeline: pipeline, recognizer: recognizer),
            folders: folders,
            notes: notes,
            availability: availability,
            onCancel: onCancel,
            onSaved: onSaved
        )
    }

    init(
        model: LensViewModel,
        folders: [FolderSummary] = [],
        notes: [NoteSummary] = [],
        availability: any LensCaptureAvailability = SystemLensCaptureAvailability(),
        onCancel: (() -> Void)? = nil,
        onSaved: @escaping (LensReceipt) -> Void
    ) {
        #if DEBUG
        let availability: any LensCaptureAvailability =
            LensFixture.text == nil ? availability : LensFixtureAvailability()
        #endif
        _flow = State(initialValue: LensFlowController(model: model, availability: availability))
        self.folders = folders
        self.notes = notes
        self.onCancel = onCancel
        self.onSaved = onSaved
    }

    var body: some View {
        Group {
            switch flow.screen {
            case .review:
                LensReviewView(
                    model: model,
                    folders: folders,
                    notes: notes,
                    isDocumentScannerSupported: flow.availability.isDocumentScannerSupported,
                    isCameraAvailable: flow.availability.isCameraAvailable,
                    onAddPages: { source in Task { await flow.launch(source) } },
                    onSaved: { receipt in
                        onSaved(receipt)
                        dismiss()
                    },
                    onCancel: { cancelSheet() }
                )
                .sheet(
                    item: reviewPermissionBinding,
                    onDismiss: { flow.permissionSheetDismissed() },
                    content: { permissionView($0) }
                )
            case let .permission(block):
                permissionView(block)
            case .loadingPhotos:
                loadingPhotosView
            case .chooser:
                LensSourceChooserView(
                    isDocumentScannerSupported: flow.availability.isDocumentScannerSupported,
                    isCameraAvailable: flow.availability.isCameraAvailable,
                    onSelect: { source in Task { await flow.launch(source) } },
                    onCancel: { cancelSheet() }
                )
            }
        }
        .interactiveDismissDisabled(!model.pages.isEmpty || model.saveState.isBusy)
        // On iPad a form-sized sheet hides the page preview or Save to below
        // the fold. Page size shows both; iPhone already fills the screen.
        .presentationSizing(.page)
        .task { await flow.triggerInitialLaunchIfNeeded() }
        .task { await watchAppDidBecomeActive() }
        .onDisappear {
            photoCancelCheckTask?.cancel()
            model.cancelPendingWork()
        }
        .fullScreenCover(item: $flow.activeCapture, onDismiss: dismissIfEmptyAfterInitialCancel) { source in
            fullScreenCaptureView(for: source)
        }
        .photosPicker(
            isPresented: $flow.isPhotoPickerPresented,
            selection: $pickedPhotoItems,
            maxSelectionCount: max(1, model.remainingPageCapacity),
            matching: .images
        )
        .onChange(of: pickedPhotoItems) { _, items in
            guard !items.isEmpty else { return }
            photoCancelCheckTask?.cancel()
            pickedPhotoItems = []
            loadPickedPhotos(items)
        }
        .onChange(of: flow.isPhotoPickerPresented) { wasPresented, isPresented in
            if wasPresented, !isPresented {
                schedulePhotoPickerCancelCheck()
            }
        }
        .alert(
            photoLoadError?.title ?? "",
            isPresented: Binding(
                get: { photoLoadError != nil },
                set: { if !$0 { photoLoadError = nil } }
            )
        ) {
            Button("OK", role: .cancel) { photoLoadError = nil }
        } message: {
            Text(photoLoadError?.guidance ?? "")
        }
    }

    private var reviewPermissionBinding: Binding<LensPermissionBlock?> {
        Binding(
            get: { flow.reviewPermissionBlock },
            set: { if $0 == nil { _ = flow.cancelPermissionBlock() } }
        )
    }

    private func permissionView(_ block: LensPermissionBlock) -> some View {
        LensCameraPermissionView(
            block: block,
            onOpenSettings: { openSettings() },
            onChoosePhotos: { flow.choosePhotosFromPermissionBlock() },
            onCancel: {
                if flow.cancelPermissionBlock() { cancelSheet() }
            }
        )
    }

    @ViewBuilder
    private func fullScreenCaptureView(for source: LensFullScreenCapture) -> some View {
        #if DEBUG
        if let text = LensFixture.text {
            LensFixtureCamera(text: text) { page in
                model.appendPages([page], from: source == .documentScan ? .documentScan : .cameraPhoto)
            }
        } else {
            systemCaptureView(for: source)
        }
        #else
        systemCaptureView(for: source)
        #endif
    }

    @ViewBuilder
    private func systemCaptureView(for source: LensFullScreenCapture) -> some View {
        switch source {
        case .documentScan:
            NoteDocumentScanner { scanned in
                model.appendPages(scanned, from: .documentScan)
            }
            .ignoresSafeArea()
        case .cameraPhoto:
            InboxCameraPicker { data in
                if let image = LensImageImport.downsample(data) {
                    model.appendPages([image], from: .cameraPhoto)
                }
            }
            .ignoresSafeArea()
        }
    }

    private var loadingPhotosView: some View {
        NavigationStack {
            ProgressView { Text("Loading photos...") }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Tokens.Canvas.background.color)
                .navigationTitle("Lens")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(LensCopy.cancel) { cancelSheet() }
                    }
                }
        }
    }

    // MARK: - Source Orchestration

    private func watchAppDidBecomeActive() async {
        for await _ in NotificationCenter.default.notifications(named: UIApplication.didBecomeActiveNotification) {
            flow.refreshPermissionAfterActivation()
        }
    }

    private func schedulePhotoPickerCancelCheck() {
        photoCancelCheckTask?.cancel()
        photoCancelCheckTask = Task { @MainActor in
            await Task.yield()
            guard !Task.isCancelled, !flow.isPhotoPickerPresented, pickedPhotoItems.isEmpty,
                  !flow.isLoadingPhotos else {
                return
            }
            dismissIfEmptyAfterInitialCancel()
        }
    }

    private func loadPickedPhotos(_ items: [PhotosPickerItem]) {
        flow.isLoadingPhotos = true
        Task {
            var images: [UIImage] = []
            var hadFailure = false
            for item in items {
                if let data = try? await item.loadTransferable(type: Data.self),
                   let image = await Task.detached(operation: { LensImageImport.downsample(data) }).value {
                    images.append(image)
                } else {
                    hadFailure = true
                }
            }
            flow.isLoadingPhotos = false
            if !images.isEmpty {
                model.appendPages(images, from: .photoLibrary)
            }
            if hadFailure {
                Log.capture.error("lens photo import failed", .code("lens.photo.loadFailed"))
                photoLoadError = ErrorMapping.lensPhotoLoadFailed
            } else if images.isEmpty {
                dismissIfEmptyAfterInitialCancel()
            }
        }
    }

    private func dismissIfEmptyAfterInitialCancel() {
        model.handleInitialCaptureCancelled()
        if model.shouldDismissOnEmptyCancel {
            cancelSheet()
        }
    }

    private func cancelSheet() {
        photoCancelCheckTask?.cancel()
        model.cancelPendingWork()
        onCancel?()
        dismiss()
    }

    private func openSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) {
            openURL(url)
        }
    }
}
