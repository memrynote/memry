#if DEBUG
import SwiftUI
import UIKit

// Lens step 09 (#5982). A stand-in camera for UI tests, compiled only in
// Debug and on only when the app launches with `--memry-lens-fixture`. The
// Simulator has no camera and no document scanner, so this replaces where
// pages come from and nothing else: Scan document and Take photo open a
// screen whose Capture button hands over a rendered page of text. Review,
// Vision, the PDF, the save and the vault are the real ones, so a UI test
// drives the flow a user does. Release builds contain none of this.

enum LensFixture {
    static let argument = "--memry-lens-fixture"

    /// The fixture page's text: the launch argument after the flag, its
    /// lines split on `|`. `nil` when the flag is absent.
    static var text: String? {
        let arguments = ProcessInfo.processInfo.arguments
        guard let flag = arguments.firstIndex(of: argument) else { return nil }
        let next = arguments.index(after: flag)
        guard next < arguments.endIndex, !arguments[next].hasPrefix("-") else { return "MEMRY LENS FIXTURE" }
        return arguments[next]
    }

    /// Black bold lines on white, sized like a downsampled camera page.
    static func page(_ text: String) -> UIImage {
        let lines = text.split(separator: "|").map(String.init)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let size = CGSize(width: 1600, height: 260 + CGFloat(lines.count) * 200)
        return UIGraphicsImageRenderer(size: size, format: format).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(origin: .zero, size: size))
            let attributes: [NSAttributedString.Key: Any] = [
                .font: UIFont.systemFont(ofSize: 96, weight: .bold), .foregroundColor: UIColor.black
            ]
            for (index, line) in lines.enumerated() {
                (line as NSString).draw(at: CGPoint(x: 80, y: 100 + CGFloat(index) * 200), withAttributes: attributes)
            }
        }
    }
}

/// A scanner and a camera that are always there and always allowed.
@MainActor
struct LensFixtureAvailability: LensCaptureAvailability {
    var isDocumentScannerSupported: Bool { true }
    var isCameraAvailable: Bool { true }
    func cameraAuthorizationStatus() -> CaptureAuthorizationStatus { .authorized }
    func requestCameraAccess() async -> Bool { true }
}

/// The fixture's camera screen: the page it will hand over, and Capture.
struct LensFixtureCamera: View {
    let text: String
    let onCapture: (UIImage) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let page = LensFixture.page(text)
        NavigationStack {
            VStack(spacing: Tokens.Space.section) {
                Image(uiImage: page)
                    .resizable()
                    .scaledToFit()
                    .accessibilityHidden(true)
                Button("Capture") {
                    onCapture(page)
                    dismiss()
                }
                .memryPrimaryAction()
                .accessibilityIdentifier("lens.fixture.capture")
            }
            .padding(Tokens.Space.screenInline)
            .navigationTitle("Fixture camera")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(LensCopy.cancel) { dismiss() }
                }
            }
        }
    }
}
#endif
