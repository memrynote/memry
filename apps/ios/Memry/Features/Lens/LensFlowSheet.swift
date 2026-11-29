import MemryCore
import PhotosUI
import SwiftUI
import UIKit

// Lens step 05 (#5978). Top-level Lens capture and review sheet. Launches the
// requested capture source immediately, dismisses cleanly on cancel-with-zero-
// pages, falls back to `LensSourceChooserView` when hardware is unavailable
// (for example on Simulator), keeps `.restricted` distinct from `.denied`, and
// hands off to `LensReviewView` as soon as at least one page lands.

struct LensFlowSheet: View {
    private enum ActiveFullScreenCapture: Identifiable {
        case documentScan
        case cameraPhoto

        var id: Int { hashValue }
    }

    @State private var model: LensViewModel
    private let availability: any LensCaptureAvailability
    private let folders: [FolderSummary]
    private let notes: [NoteSummary]
    private let onSaved: (LensReceipt) -> Void
    private let onCancel: (() -> Void)?

    @State private var activeCapture: ActiveFullScreenCapture?
    @State private var isPhotoPickerPresented = false
    @State private var pickedPhotoItems: [PhotosPickerItem] = []
    @State private var isLoadingPhotos = false
    @State private var photoLoadError: UserFacingError?
    @State private var permissionBlock: LensPermissionBlock?
    @State private var hasTriggeredInitialLaunch = false
    @State private var photoCancelCheckTask: Task<Void, Never>?

    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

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
        _model = State(initialValue: LensViewModel(
            request: request,
            pipeline: pipeline,
            recognizer: recognizer
        ))
        self.availability = availability
        self.folders = folders
        self.notes = notes
        self.onCancel = onCancel
        self.onSaved = onSaved
    }

    init(
        model: LensViewModel,
        folders: [FolderSummary] = [],
        notes: [NoteSummary] = [],
        availability: any LensCaptureAvailability = SystemLensCaptureAvailability(),
        onCancel: (() -> Void)? = nil,
        onSaved: @escaping (LensReceipt) -> Void
    ) {
        _model = State(initialValue: model)
        self.availability = availability
        self.folders = folders
        self.notes = notes
        self.onCancel = onCancel
        self.onSaved = onSaved
    }

    var body: some View {
        Group {
            if let permissionBlock {
                LensCameraPermissionView(
                    block: permissionBlock,
                    onOpenSettings: { openSettings() },
                    onChoosePhotos: {
                        self.permissionBlock = nil
                        launchSource(.photoLibrary)
                    },
                    onCancel: { cancelSheet() }
                )
            } else if !model.pages.isEmpty {
                LensReviewView(
                    model: model,
                    folders: folders,
                    notes: notes,
                    isDocumentScannerSupported: availability.isDocumentScannerSupported,
                    isCameraAvailable: availability.isCameraAvailable,
                    onAddPages: { launchSource($0) },
                    onSaved: { receipt in
                        onSaved(receipt)
                        dismiss()
                    },
                    onCancel: { cancelSheet() }
                )
            } else if isLoadingPhotos {
                loadingPhotosView
            } else {
                LensSourceChooserView(
                    isDocumentScannerSupported: availability.isDocumentScannerSupported,
                    isCameraAvailable: availability.isCameraAvailable,
                    onSelect: { launchSource($0) },
                    onCancel: { cancelSheet() }
                )
            }
        }
        .task { await triggerInitialLaunchIfNeeded() }
        .task { await watchAppDidBecomeActive() }
        .onDisappear {
            photoCancelCheckTask?.cancel()
            model.cancelPendingWork()
        }
        .fullScreenCover(item: $activeCapture, onDismiss: dismissIfEmptyAfterInitialCancel) { source in
            fullScreenCaptureView(for: source)
        }
        .photosPicker(
            isPresented: $isPhotoPickerPresented,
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
        .onChange(of: isPhotoPickerPresented) { wasPresented, isPresented in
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

    @ViewBuilder
    private func fullScreenCaptureView(for source: ActiveFullScreenCapture) -> some View {
        switch source {
        case .documentScan:
            NoteDocumentScanner { scanned in
                model.appendPages(scanned, from: .documentScan)
            }
            .ignoresSafeArea()
        case .cameraPhoto:
            InboxCameraPicker { data in
                if let image = UIImage(data: data) {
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

    private func triggerInitialLaunchIfNeeded() async {
        guard !hasTriggeredInitialLaunch else { return }
        hasTriggeredInitialLaunch = true
        guard model.pages.isEmpty else { return }
        switch model.request.initialSource {
        case .chooseSource:
            return
        case .documentScan:
            guard availability.isDocumentScannerSupported else { return }
            await launchCameraBackedSource(.documentScan)
        case .cameraPhoto:
            guard availability.isCameraAvailable else { return }
            await launchCameraBackedSource(.cameraPhoto)
        case .photoLibrary:
            isPhotoPickerPresented = true
        }
    }

    private func launchSource(_ source: LensCaptureSource) {
        switch source {
        case .documentScan:
            guard availability.isDocumentScannerSupported else { return }
            Task { await launchCameraBackedSource(.documentScan) }
        case .cameraPhoto:
            guard availability.isCameraAvailable else { return }
            Task { await launchCameraBackedSource(.cameraPhoto) }
        case .photoLibrary:
            isPhotoPickerPresented = true
        case .chooseSource:
            break
        }
    }

    private func launchCameraBackedSource(_ target: ActiveFullScreenCapture) async {
        var status = availability.cameraAuthorizationStatus()
        if status == .notDetermined {
            _ = await availability.requestCameraAccess()
            status = availability.cameraAuthorizationStatus()
        }
        switch status {
        case .authorized:
            permissionBlock = nil
            activeCapture = target
        case .restricted:
            permissionBlock = .restricted
        case .denied, .unrecognized, .notDetermined:
            permissionBlock = .denied
        }
    }

    private func watchAppDidBecomeActive() async {
        for await _ in NotificationCenter.default.notifications(named: UIApplication.didBecomeActiveNotification) {
            guard permissionBlock != nil else { continue }
            if availability.cameraAuthorizationStatus() == .authorized {
                permissionBlock = nil
            }
        }
    }

    private func schedulePhotoPickerCancelCheck() {
        photoCancelCheckTask?.cancel()
        photoCancelCheckTask = Task { @MainActor in
            await Task.yield()
            guard !Task.isCancelled, !isPhotoPickerPresented, pickedPhotoItems.isEmpty, !isLoadingPhotos else {
                return
            }
            dismissIfEmptyAfterInitialCancel()
        }
    }

    private func loadPickedPhotos(_ items: [PhotosPickerItem]) {
        isLoadingPhotos = true
        Task {
            var images: [UIImage] = []
            var hadFailure = false
            for item in items {
                if let data = try? await item.loadTransferable(type: Data.self),
                   let image = UIImage(data: data) {
                    images.append(image)
                } else {
                    hadFailure = true
                }
            }
            isLoadingPhotos = false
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
