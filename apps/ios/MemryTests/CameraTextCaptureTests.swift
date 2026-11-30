import Testing
import UIKit

@testable import Memry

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

/// #6120: the system's Scan Text is offered only where it can start, and
/// never with camera access off. The Simulator has no camera text input.
@Suite("CameraTextCapture")
@MainActor
struct CameraTextCaptureTests {
    @Test func it_is_offered_where_the_text_view_takes_it_and_camera_access_is_on() {
        let textView = UITextView()
        for status in [CaptureAuthorizationStatus.authorized, .notDetermined] {
            let available = MockCameraTextCaptureChecker(canPerform: true, status: status)
            #expect(CameraTextCapture.isAvailable(for: textView, checker: available))
            #expect(CameraTextCapture.editMenuAction(for: textView, checker: available) != nil)
        }

        for blockedStatus in [CaptureAuthorizationStatus.restricted, .denied, .unrecognized] {
            let blocked = MockCameraTextCaptureChecker(canPerform: true, status: blockedStatus)
            #expect(!CameraTextCapture.isAvailable(for: textView, checker: blocked))
            #expect(CameraTextCapture.editMenuAction(for: textView, checker: blocked) == nil)
        }

        let unsupported = MockCameraTextCaptureChecker(canPerform: false, status: .authorized)
        #expect(!CameraTextCapture.isAvailable(for: textView, checker: unsupported))
        #expect(CameraTextCapture.editMenuAction(for: textView, checker: unsupported) == nil)
    }

    @Test func the_simulator_has_no_camera_text_input() {
        #expect(!CameraTextCapture.isAvailable, "every Scan text entry point hides on the Simulator")
    }
}
