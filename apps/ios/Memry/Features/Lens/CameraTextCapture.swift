import UIKit

// The system's Scan Text (`captureTextFromCamera`, #6120): the camera input
// that types what it reads into the focused text view, every app-wide entry
// point's one way to scan text.
//
// **When it is offered.** UIKit answers `canPerformAction` for it on a text
// view that is editable, has no selected range, and while
// `UIKeyboardCameraSession.isEnabled`, the device's camera text input
// (`-[UITextInputController _shouldHandleResponderAction:withSender:]`,
// iOS 27.2). It looks at neither the window nor the first responder, so a
// bare text view answers for the device (`isAvailable`). Camera access off
// hides it too: the camera would open onto nothing.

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

@MainActor
enum CameraTextCapture {
    /// This device can scan text into a text field: what an entry point with
    /// no field focused yet (Notes "+", ⇧⌘T, a Journal day, Quick Capture,
    /// the Inbox composer) shows its Scan text by.
    static var isAvailable: Bool {
        allows(SystemCaptureAuthorization().status()) && deviceScansText
    }

    /// The device's camera text input, which does not change while the app
    /// runs: asked of a bare text view once, not on every redraw.
    private static let deviceScansText = SystemCameraTextCaptureChecker().canCaptureTextFromCamera(on: UITextView())

    /// Whether `responder` can start Scan Text now. Restricted camera
    /// policies (MDM / Screen Time) and denied access always report `false`.
    static func isAvailable(
        for responder: UIResponder & UIKeyInput,
        checker: any CameraTextCaptureChecking = SystemCameraTextCaptureChecker()
    ) -> Bool {
        allows(checker.cameraAuthorizationStatus()) && checker.canCaptureTextFromCamera(on: responder)
    }

    /// Camera access that does not refuse Scan Text. The system's camera
    /// input never asks for it, so `.notDetermined` scans.
    static func allows(_ status: CaptureAuthorizationStatus) -> Bool {
        status != .restricted && status != .denied && status != .unrecognized
    }

    /// UIKit's Scan Text `UIAction` for `responder`'s edit menu, or `nil`
    /// when it cannot start there.
    static func editMenuAction(
        for responder: UIResponder & UIKeyInput,
        identifier: UIAction.Identifier? = nil,
        checker: any CameraTextCaptureChecking = SystemCameraTextCaptureChecker()
    ) -> UIAction? {
        guard isAvailable(for: responder, checker: checker) else { return nil }
        return UIAction.captureTextFromCamera(responder: responder, identifier: identifier)
    }

    /// Starts Scan Text in the field the caller focuses, once it holds the
    /// caret: a SwiftUI focus lands a few turns after it is asked for, and a
    /// menu that was open gives the caret back as it closes. `wasFocused`:
    /// the field held the caret before the tap. Otherwise the text input
    /// that held it then is not the field, so the scan waits for the caret
    /// to move off it: on iPad a note's block beside the Inbox can hold it.
    /// Nothing starts when no field takes the caret within half a second, or
    /// the one that does cannot scan; the field keeps its text either way.
    static func startInFirstResponder(
        wasFocused: Bool,
        window: @MainActor () -> UIWindow? = PresentingWindow.resolve,
        checker: any CameraTextCaptureChecking = SystemCameraTextCaptureChecker(),
        start: @MainActor (UIView & UIKeyInput) -> Void = { $0.captureTextFromCamera(nil) }
    ) async {
        let before = wasFocused ? nil : window().flatMap(firstResponder(in:))
        for _ in 0 ..< 10 {
            try? await Task.sleep(for: .milliseconds(50))
            guard let field = window().flatMap(firstResponder(in:)), field !== before else { continue }
            guard isAvailable(for: field, checker: checker) else { break }
            return start(field)
        }
        Log.capture.info("scan text did not start: no field that takes it")
    }

    /// The text input holding the caret in `view`'s tree.
    private static func firstResponder(in view: UIView) -> (UIView & UIKeyInput)? {
        if view.isFirstResponder, let input = view as? UIView & UIKeyInput { return input }
        for subview in view.subviews {
            if let input = firstResponder(in: subview) { return input }
        }
        return nil
    }
}
