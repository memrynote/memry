import Foundation
import Observation

// Lens step 05 (#5978). Capture-source orchestration for `LensFlowSheet`:
// initial launch, camera permission checks, and which screen shows. With
// pages captured, a camera permission block is presented over review, and
// dismissing it returns to review, so a denied camera never discards pages.

enum LensFullScreenCapture: Identifiable, Hashable {
    case documentScan
    case cameraPhoto

    var id: Self { self }
}

enum LensFlowScreen: Equatable {
    case review
    case permission(LensPermissionBlock)
    case loadingPhotos
    case chooser
}

@MainActor
@Observable
final class LensFlowController {
    let model: LensViewModel
    @ObservationIgnored let availability: any LensCaptureAvailability

    var activeCapture: LensFullScreenCapture?
    var isPhotoPickerPresented = false
    var isLoadingPhotos = false
    private(set) var permissionBlock: LensPermissionBlock?

    @ObservationIgnored private var hasTriggeredInitialLaunch = false
    @ObservationIgnored private var opensPhotoPickerAfterPermissionSheet = false

    init(model: LensViewModel, availability: any LensCaptureAvailability) {
        self.model = model
        self.availability = availability
    }

    var screen: LensFlowScreen {
        if !model.pages.isEmpty { return .review }
        if let permissionBlock { return .permission(permissionBlock) }
        return isLoadingPhotos ? .loadingPhotos : .chooser
    }

    /// Permission block shown as a sheet over review; nil while review is not on screen.
    var reviewPermissionBlock: LensPermissionBlock? {
        model.pages.isEmpty ? nil : permissionBlock
    }

    func triggerInitialLaunchIfNeeded() async {
        guard !hasTriggeredInitialLaunch else { return }
        hasTriggeredInitialLaunch = true
        guard model.pages.isEmpty, model.request.initialSource != .chooseSource else { return }
        await launch(model.request.initialSource)
    }

    func launch(_ source: LensCaptureSource) async {
        switch source {
        case .documentScan:
            guard availability.isDocumentScannerSupported else { return }
            await launchCameraBacked(.documentScan)
        case .cameraPhoto:
            guard availability.isCameraAvailable else { return }
            await launchCameraBacked(.cameraPhoto)
        case .photoLibrary:
            isPhotoPickerPresented = true
        case .chooseSource:
            break
        }
    }

    /// Cancel on the permission block. Returns true only when no pages exist
    /// and the whole Lens sheet should close.
    func cancelPermissionBlock() -> Bool {
        permissionBlock = nil
        return model.pages.isEmpty
    }

    func choosePhotosFromPermissionBlock() {
        if model.pages.isEmpty {
            permissionBlock = nil
            isPhotoPickerPresented = true
        } else {
            // The picker can only present once the permission sheet is gone.
            opensPhotoPickerAfterPermissionSheet = true
            permissionBlock = nil
        }
    }

    func permissionSheetDismissed() {
        permissionBlock = nil
        guard opensPhotoPickerAfterPermissionSheet else { return }
        opensPhotoPickerAfterPermissionSheet = false
        isPhotoPickerPresented = true
    }

    func refreshPermissionAfterActivation() {
        if permissionBlock != nil, availability.cameraAuthorizationStatus() == .authorized {
            permissionBlock = nil
        }
    }

    private func launchCameraBacked(_ target: LensFullScreenCapture) async {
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
}
