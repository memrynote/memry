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

extension KeyWindowSuites {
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

        // MARK: Starting in a SwiftUI field (Quick Capture, the Inbox)

        private final class Started {
            var views: [UIView] = []
            /// Each look for the caret's field, the first for the one before the tap.
            var looks = 0
        }

        private func window(_ count: Int) throws -> (UIWindow, [UITextView]) {
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.frame = CGRect(x: 0, y: 0, width: 400, height: 400)
            window.rootViewController = UIViewController()
            let fields = (0 ..< count).map { index in
                let field = UITextView(frame: CGRect(x: 0, y: CGFloat(index) * 100, width: 400, height: 80))
                window.rootViewController?.view.addSubview(field)
                return field
            }
            window.makeKeyAndVisible()
            return (window, fields)
        }

        /// REVIEW-6134: on iPad a note's block beside the Inbox holds the caret
        /// as the composer's Scan text is tapped; the camera waits for the
        /// composer to take it.
        @Test func scan_text_never_starts_in_the_field_that_held_the_caret_before_the_tap() async throws {
            let (window, fields) = try window(2)
            defer { window.isHidden = true }
            #expect(fields[0].becomeFirstResponder())
            let started = Started()
            let checker = MockCameraTextCaptureChecker(canPerform: true)

            let start = Task {
                await CameraTextCapture.startInFirstResponder(
                    wasFocused: false,
                    window: {
                        started.looks += 1
                        return window
                    },
                    checker: checker,
                    start: { started.views.append($0) }
                )
            }
            // VERIFY-6134: it looked twice while the field that held the caret
            // still held it, so only the guard kept the scan from starting there.
            for _ in 0 ..< 100 where started.looks < 3 {
                try await Task.sleep(for: .milliseconds(10))
            }
            #expect(started.looks >= 3)
            #expect(fields[0].isFirstResponder)
            #expect(started.views.isEmpty)
            #expect(fields[1].becomeFirstResponder())
            await start.value

            #expect(started.views == [fields[1]])
        }

        @Test func scan_text_starts_in_the_field_that_already_held_the_caret() async throws {
            let (window, fields) = try window(1)
            defer { window.isHidden = true }
            #expect(fields[0].becomeFirstResponder())
            let started = Started()

            await CameraTextCapture.startInFirstResponder(
                wasFocused: true, window: { window }, checker: MockCameraTextCaptureChecker(canPerform: true),
                start: { started.views.append($0) }
            )

            #expect(started.views == [fields[0]])
        }

        @Test func scan_text_starts_nothing_when_the_caret_never_moves() async throws {
            let (window, fields) = try window(1)
            defer { window.isHidden = true }
            #expect(fields[0].becomeFirstResponder())
            let started = Started()

            await CameraTextCapture.startInFirstResponder(
                wasFocused: false, window: { window }, checker: MockCameraTextCaptureChecker(canPerform: true),
                start: { started.views.append($0) }
            )

            #expect(started.views.isEmpty)
        }
    }
}
