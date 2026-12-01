import UIKit

/// Routing choice for Scan Text invocations from an editable surface.
enum CameraTextCaptureRoute: Equatable, Sendable {
    /// Apple's native inline Live Text camera input (`captureTextFromCamera`).
    case nativeCameraCapture
    /// Memry's `LiveTextScannerSheet`, used when multi-block capture is
    /// requested or native `captureTextFromCamera` is unavailable.
    case liveScannerSheet
}

/// Checks whether a responder can invoke UIKit's `captureTextFromCamera`.
/// Injected in unit tests because simulators report no camera hardware and
/// cannot simulate `.restricted` camera authorization.
@MainActor
protocol CameraTextCaptureChecking {
    func canCaptureTextFromCamera(on responder: UIResponder & UIKeyInput) -> Bool
    func cameraAuthorizationStatus() -> CaptureAuthorizationStatus
}

@MainActor
struct SystemCameraTextCaptureChecker: CameraTextCaptureChecking {
    private let authorization: any CaptureAuthorizing

    init(authorization: any CaptureAuthorizing = SystemCaptureAuthorization()) {
        self.authorization = authorization
    }

    func canCaptureTextFromCamera(on responder: UIResponder & UIKeyInput) -> Bool {
        responder.canPerformAction(#selector(UIResponder.captureTextFromCamera(_:)), withSender: nil)
    }

    func cameraAuthorizationStatus() -> CaptureAuthorizationStatus {
        authorization.status()
    }
}

/// Helper encapsulating iOS's native `UIResponder.captureTextFromCamera` action
/// so `BlockTextView`'s caret edit menu and editor toolbar can offer native
/// Scan Text in one call and fall back cleanly to `LiveTextScannerSheet`.
@MainActor
enum CameraTextCapture {
    /// Whether the current device and camera policy allow native Scan Text on a
    /// standard editable text view.
    static var isAvailable: Bool {
        let probe = UITextView()
        return isAvailable(for: probe)
    }

    /// Whether `responder` can perform native `captureTextFromCamera` right now.
    /// Restricted camera policies (MDM / Screen Time) always report `false`.
    static func isAvailable(
        for responder: UIResponder & UIKeyInput,
        checker: any CameraTextCaptureChecking = SystemCameraTextCaptureChecker()
    ) -> Bool {
        let status = checker.cameraAuthorizationStatus()
        guard status != .restricted, status != .denied, status != .unrecognized else { return false }
        return checker.canCaptureTextFromCamera(on: responder)
    }

    /// Chooses between inline native `captureTextFromCamera` and Memry's
    /// `LiveTextScannerSheet`. Multi-block requests or unavailable responders
    /// always route to `LiveTextScannerSheet`.
    static func preferredRoute(
        for responder: (UIResponder & UIKeyInput)?,
        multiBlock: Bool = false,
        checker: any CameraTextCaptureChecking = SystemCameraTextCaptureChecker()
    ) -> CameraTextCaptureRoute {
        guard !multiBlock, let responder, isAvailable(for: responder, checker: checker) else {
            return .liveScannerSheet
        }
        return .nativeCameraCapture
    }

    /// Builds UIKit's native Scan Text `UIAction` for `responder`'s edit menu
    /// when available, or returns `nil` when unavailable.
    static func editMenuAction(
        for responder: UIResponder & UIKeyInput,
        identifier: UIAction.Identifier? = nil,
        checker: any CameraTextCaptureChecking = SystemCameraTextCaptureChecker()
    ) -> UIAction? {
        guard isAvailable(for: responder, checker: checker) else { return nil }
        return UIAction.captureTextFromCamera(responder: responder, identifier: identifier)
    }

    /// Invokes `captureTextFromCamera` directly on `responder` when available.
    /// Returns `false` when the caller should fall back to `LiveTextScannerSheet`.
    @discardableResult
    static func trigger(
        on responder: UIResponder & UIKeyInput,
        checker: any CameraTextCaptureChecking = SystemCameraTextCaptureChecker()
    ) -> Bool {
        guard isAvailable(for: responder, checker: checker) else { return false }
        Log.capture.info("native camera text capture started")
        responder.captureTextFromCamera(nil)
        return true
    }
}
