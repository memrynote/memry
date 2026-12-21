import AVFoundation
import SwiftUI
import UIKit

/// What the QR scan's camera sees. Without it the camera runs with nothing on
/// screen, and on iPad, where the back camera faces away from the user, the
/// scan reads as a camera that never opened.
struct CameraViewfinder: UIViewRepresentable {
    let preview: CameraPreview

    func makeUIView(context: Context) -> PreviewView {
        let view = PreviewView()
        view.attach(preview)
        return view
    }

    func updateUIView(_ view: PreviewView, context: Context) {
        view.attach(preview)
    }

    static func dismantleUIView(_ view: PreviewView, coordinator: ()) {
        view.detach()
    }

    final class PreviewView: UIView {
        override static var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }

        private var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
        private var rotation: AVCaptureDevice.RotationCoordinator?
        private var observation: NSKeyValueObservation?

        func detach() {
            observation = nil
            rotation = nil
            previewLayer.session = nil
        }

        func attach(_ preview: CameraPreview) {
            guard previewLayer.session !== preview.session else { return }
            detach()
            previewLayer.session = preview.session
            previewLayer.videoGravity = .resizeAspectFill
            // Keeps the picture upright in every iPad orientation.
            guard let input = preview.session.inputs.first as? AVCaptureDeviceInput else { return }
            let coordinator = AVCaptureDevice.RotationCoordinator(device: input.device, previewLayer: previewLayer)
            rotation = coordinator
            observation = coordinator.observe(\.videoRotationAngleForHorizonLevelPreview, options: [.initial, .new]) {
                [weak self] coordinator, _ in
                let angle = coordinator.videoRotationAngleForHorizonLevelPreview
                let source = ObjectIdentifier(coordinator)
                DispatchQueue.main.async { [weak self] in
                    guard let self, let rotation = self.rotation, ObjectIdentifier(rotation) == source,
                          let connection = self.previewLayer.connection,
                          connection.isVideoRotationAngleSupported(angle) else { return }
                    connection.videoRotationAngle = angle
                }
            }
        }
    }
}
