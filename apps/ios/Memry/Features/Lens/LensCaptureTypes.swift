import Foundation
import ImageIO
import UIKit
import VisionKit

// Lens step 05 (#5978). Value types, capture availability seam, and mapped
// errors shared by `LensViewModel`, `LensFlowSheet`, and `LensReviewView`.

/// Entry source that launches `LensFlowSheet`.
enum LensCaptureSource: String, CaseIterable, Equatable, Hashable, Identifiable, Sendable {
    case documentScan
    case cameraPhoto
    case photoLibrary
    case chooseSource

    var id: String { rawValue }

    /// Document scans default to Searchable PDF; camera/photo imports default to Images.
    var defaultOutputMode: LensOutputMode {
        switch self {
        case .documentScan: .searchablePDF
        case .cameraPhoto, .photoLibrary, .chooseSource: .images
        }
    }
}

/// Parameters configuring a Lens capture session.
struct LensLaunchRequest: Equatable, Sendable {
    let initialSource: LensCaptureSource
    let defaultDestination: LensDestination
    let currentNote: (id: String, title: String)?

    init(
        initialSource: LensCaptureSource,
        defaultDestination: LensDestination,
        currentNote: (id: String, title: String)? = nil
    ) {
        self.initialSource = initialSource
        self.defaultDestination = defaultDestination
        self.currentNote = currentNote
    }

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.initialSource == rhs.initialSource
            && lhs.defaultDestination == rhs.defaultDestination
            && lhs.currentNote?.id == rhs.currentNote?.id
            && lhs.currentNote?.title == rhs.currentNote?.title
    }
}

/// One scanned or imported page held in memory until the user taps Save.
struct LensCapturedPage: Identifiable, Equatable, Sendable {
    let id: UUID
    let image: UIImage

    init(id: UUID = UUID(), image: UIImage) {
        self.id = id
        self.image = image
    }

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.id == rhs.id
    }
}

/// Lifecycle of on-device Vision OCR over the captured pages.
enum LensOCRState: Equatable, Sendable {
    case idle
    case running(completed: Int, total: Int)
    case ready(LensOCRDocument)
    case failed(UserFacingError)

    var isRunning: Bool {
        if case .running = self { return true }
        return false
    }
}

/// Lifecycle of building and persisting the chosen Lens output. `.saved` is
/// terminal: the sheet is closing and a second Save would duplicate the write.
enum LensSaveState: Equatable, Sendable {
    case idle
    case buildingPDF
    case saving
    case saved
    case failed(UserFacingError)

    var isBusy: Bool {
        switch self {
        case .buildingPDF, .saving, .saved: true
        case .idle, .failed: false
        }
    }

    var failure: UserFacingError? {
        if case let .failed(error) = self { return error }
        return nil
    }
}

/// Camera permission block rendered by `LensCameraPermissionView`.
/// `.restricted` (MDM/Screen Time, no Settings button) stays separate from `.denied`.
enum LensPermissionBlock: Equatable, Sendable, Identifiable {
    case denied
    case restricted

    var id: Self { self }
}

/// Decodes imported photos straight to the OCR/PDF working size so a large
/// library pick never holds full-resolution bitmaps in memory.
enum LensImageImport {
    static func downsample(_ data: Data, maxLongEdge: CGFloat = VisionLensOCR.maxPDFRenderLongEdge) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxLongEdge
        ]
        guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
            return nil
        }
        return UIImage(cgImage: cgImage)
    }
}

/// Hardware and camera-permission probe for `LensFlowSheet`.
/// Keeps `.restricted` strictly separate from `.denied` (`Camera.swift`).
@MainActor
protocol LensCaptureAvailability {
    var isDocumentScannerSupported: Bool { get }
    var isCameraAvailable: Bool { get }
    func cameraAuthorizationStatus() -> CaptureAuthorizationStatus
    func requestCameraAccess() async -> Bool
}

@MainActor
struct SystemLensCaptureAvailability: LensCaptureAvailability {
    private let authorization: any CaptureAuthorizing

    init(authorization: any CaptureAuthorizing = SystemCaptureAuthorization()) {
        self.authorization = authorization
    }

    var isDocumentScannerSupported: Bool { VNDocumentCameraViewController.isSupported }
    var isCameraAvailable: Bool { UIImagePickerController.isSourceTypeAvailable(.camera) }
    func cameraAuthorizationStatus() -> CaptureAuthorizationStatus { authorization.status() }
    func requestCameraAccess() async -> Bool { await authorization.requestAccess() }
}

typealias LensSaveAction =
    @MainActor (LensPreparedPayload, LensDestination) async -> Result<LensReceipt, UserFacingError>
typealias LensPDFBuildAction = @Sendable ([UIImage], [LensOCRPage]) async -> Data?
typealias LensImageEncodeAction = @Sendable ([UIImage], Date) async -> [AttachmentPayload]

/// Off-main-actor default builders for searchable PDF and JPEG payloads.
enum LensPayloadDefaults {
    static func buildPDF(pages: [UIImage], ocrPages: [LensOCRPage]) async -> Data? {
        let task = Task.detached(priority: .userInitiated) {
            SearchablePDFBuilder.build(pages: pages, ocrPages: ocrPages)
        }
        return await withTaskCancellationHandler { await task.value } onCancel: { task.cancel() }
    }

    static func encodeImages(pages: [UIImage], date: Date) async -> [AttachmentPayload] {
        let task = Task.detached(priority: .userInitiated) { () -> [AttachmentPayload] in
            var payloads: [AttachmentPayload] = []
            payloads.reserveCapacity(pages.count)
            for (index, image) in pages.enumerated() {
                if Task.isCancelled { return [] }
                guard let data = image.jpegData(compressionQuality: 0.85) else { continue }
                let stem = pages.count > 1 ? "photo-\(index + 1)" : "photo"
                let filename = NoteAttachmentComposer.capturedName(stem, at: date, extension: "jpg")
                payloads.append(AttachmentPayload(filename: filename, mimeType: "image/jpeg", bytes: data))
            }
            return payloads
        }
        return await withTaskCancellationHandler { await task.value } onCancel: { task.cancel() }
    }
}

extension ErrorMapping {
    static let lensOCRFailed = UserFacingError(
        code: "lens.ocr.failed",
        title: String(localized: "Text recognition could not finish."),
        guidance: String(
            localized: "Your scanned pages are still here. Retry recognition, or save as a PDF or images."
        ),
        recourse: .retry,
        isUserVisible: true
    )

    static let lensPDFBuildFailed = UserFacingError(
        code: "lens.pdf.buildFailed",
        title: String(localized: "The searchable PDF could not be created."),
        guidance: String(localized: "Try saving again, or switch to Image mode."),
        recourse: .retry,
        isUserVisible: true
    )

    static let lensPhotoLoadFailed = UserFacingError(
        code: "lens.photo.loadFailed",
        title: String(localized: "One or more photos could not be read."),
        guidance: String(localized: "Try choosing the photos again."),
        recourse: .retry,
        isUserVisible: true
    )
}
