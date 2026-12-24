import Foundation
import ImageIO
import PDFKit
import Synchronization
import UIKit
import Vision

/// One recognized line of text in Vision's normalized coordinate space
/// (bottom-left origin, coordinates in `[0, 1]`).
struct LensOCRLine: Equatable, Sendable {
    let text: String
    let boundingBox: CGRect
}

/// OCR output for a single page of an image scan or PDF.
struct LensOCRPage: Equatable, Sendable {
    let pageIndex: Int
    let lines: [LensOCRLine]
    let fullText: String
}

/// Aggregated OCR output across one or more pages.
struct LensOCRDocument: Equatable, Sendable {
    static let maxSuggestedTitleLength = 80

    let pages: [LensOCRPage]
    let combinedText: String
    let suggestedTitle: String?

    init(pages: [LensOCRPage]) {
        self.pages = pages
        self.combinedText = Self.combineText(from: pages)
        self.suggestedTitle = Self.extractSuggestedTitle(from: pages)
    }

    init(pages: [LensOCRPage], combinedText: String, suggestedTitle: String?) {
        self.pages = pages
        self.combinedText = combinedText
        self.suggestedTitle = suggestedTitle
    }

    private static func combineText(from pages: [LensOCRPage]) -> String {
        pages
            .map { $0.fullText.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: "\n\n")
    }

    private static func extractSuggestedTitle(from pages: [LensOCRPage]) -> String? {
        for page in pages {
            for line in page.lines {
                let trimmed = line.text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty {
                    return cappedTitle(trimmed)
                }
            }
            for rawLine in page.fullText.components(separatedBy: .newlines) {
                let trimmed = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty {
                    return cappedTitle(trimmed)
                }
            }
        }
        return nil
    }

    private static func cappedTitle(_ line: String) -> String? {
        let capped = String(line.prefix(maxSuggestedTitleLength))
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return capped.isEmpty ? nil : capped
    }
}

enum LensOCRError: Error, Equatable, Sendable {
    case invalidImage
    case unreadablePDF
    case recognitionFailed
}

/// On-device text recognizer shared by Lens capture, SearchablePDFBuilder, and
/// background attachment indexing.
protocol LensTextRecognizing: Sendable {
    func recognize(image: UIImage) async throws -> LensOCRPage
    /// `onProgress` runs after each page on the recognizer's own thread.
    /// `VisionLensOCR` calls it on the queue every recognition in the process
    /// shares, so a slow callback delays every other recognition: hand the
    /// work off instead of doing it there.
    func recognize(
        images: [UIImage],
        onProgress: (@Sendable (Int, Int) -> Void)?
    ) async throws -> LensOCRDocument
    func recognize(pdfAt url: URL, maxPages: Int?) async throws -> [LensOCRPage]
}

extension LensTextRecognizing {
    func recognize(images: [UIImage]) async throws -> LensOCRDocument {
        try await recognize(images: images, onProgress: nil)
    }

    func recognize(pdfAt url: URL) async throws -> [LensOCRPage] {
        try await recognize(pdfAt: url, maxPages: nil)
    }
}

/// On-device Vision OCR engine using `VNRecognizeTextRequest` off the main actor.
/// Never logs recognized text or filenames (Constitution II).
struct VisionLensOCR: LensTextRecognizing {
    static let maxPDFRenderLongEdge: CGFloat = 2400

    /// Every recognition runs on this serial queue, one at a time. Vision's
    /// `perform` blocks its thread until work Vision hands to GCD at the
    /// caller's QoS finishes. On the Swift cooperative pool, which has one
    /// thread per core, more recognitions in flight than cores blocked every
    /// pool thread, that work never started, and the process hung (#7182).
    /// On a concurrent queue each recognition in flight held one of GCD's
    /// non-overcommit threads while it waited for Vision, and a process gets
    /// `max(64, 5 × CPUs)` of those (`kern.wq_max_constrained_threads`), so
    /// enough of them hung it the same way. Vision runs one text recognition
    /// at a time anyway (its detector's queue is serial), so one thread loses
    /// no throughput.
    private static let visionQueue = DispatchQueue(label: "com.memrynote.lens.ocr")

    /// Capture runs at `.userInitiated`; the background attachment indexer
    /// asks for `.utility`.
    var priority: DispatchQoS = .userInitiated

    func recognize(image: UIImage) async throws -> LensOCRPage {
        try await runOffPool { cancellation in
            try cancellation.check()
            return try Self.recognizeSynchronously(image: image, pageIndex: 0, cancellation: cancellation)
        }
    }

    func recognize(
        images: [UIImage],
        onProgress: (@Sendable (Int, Int) -> Void)? = nil
    ) async throws -> LensOCRDocument {
        try await runOffPool { cancellation in
            try cancellation.check()
            guard !images.isEmpty else {
                return LensOCRDocument(pages: [])
            }
            var pages: [LensOCRPage] = []
            pages.reserveCapacity(images.count)
            for (index, image) in images.enumerated() {
                try cancellation.check()
                let page = try Self.recognizeSynchronously(
                    image: image, pageIndex: index, cancellation: cancellation
                )
                pages.append(page)
                onProgress?(index + 1, images.count)
            }
            return LensOCRDocument(pages: pages)
        }
    }

    func recognize(pdfAt url: URL, maxPages: Int? = nil) async throws -> [LensOCRPage] {
        try await runOffPool { cancellation in
            try cancellation.check()
            if let maxPages, maxPages <= 0 {
                return []
            }
            guard let document = PDFDocument(url: url), !document.isLocked else {
                Log.capture.error("lens ocr could not open pdf", .code("lens.ocr.unreadablePdf"))
                throw LensOCRError.unreadablePDF
            }
            let pageLimit = maxPages.map { min($0, document.pageCount) } ?? document.pageCount
            var pages: [LensOCRPage] = []
            pages.reserveCapacity(pageLimit)
            for index in 0..<pageLimit {
                try cancellation.check()
                guard let pdfPage = document.page(at: index) else { continue }
                let page = try Self.recognizePDFPage(pdfPage, at: index, cancellation: cancellation)
                pages.append(page)
            }
            return pages
        }
    }

    /// Runs `operation` on `visionQueue` and resumes the caller when it ends.
    /// Cancelling the caller makes the operation's next `check()` throw.
    private func runOffPool<T: Sendable>(
        _ operation: @escaping @Sendable (Cancellation) throws -> T
    ) async throws -> T {
        let cancellation = Cancellation()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                Self.visionQueue.async(qos: priority) {
                    continuation.resume(with: Result { try operation(cancellation) })
                }
            }
        } onCancel: {
            cancellation.cancel()
        }
    }

    /// The caller's cancellation, readable from `visionQueue`, which has no task.
    private final class Cancellation: Sendable {
        private let cancelled = Mutex(false)

        func cancel() {
            cancelled.withLock { $0 = true }
        }

        func check() throws {
            if cancelled.withLock({ $0 }) {
                throw CancellationError()
            }
        }
    }

    private static func recognizePDFPage(
        _ pdfPage: PDFPage,
        at index: Int,
        cancellation: Cancellation
    ) throws -> LensOCRPage {
        let embedded = pdfPage.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !embedded.isEmpty {
            let lines = embedded
                .components(separatedBy: .newlines)
                .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                .filter { !$0.isEmpty }
                .map { LensOCRLine(text: $0, boundingBox: .zero) }
            return LensOCRPage(pageIndex: index, lines: lines, fullText: embedded)
        }
        guard let rendered = autoreleasepool(invoking: { rasterizePDFPage(pdfPage) }) else {
            return LensOCRPage(pageIndex: index, lines: [], fullText: "")
        }
        return try recognizeSynchronously(image: rendered, pageIndex: index, cancellation: cancellation)
    }

    private static func recognizeSynchronously(
        image: UIImage,
        pageIndex: Int,
        cancellation: Cancellation
    ) throws -> LensOCRPage {
        try autoreleasepool {
            guard image.size.width > 0, image.size.height > 0 else {
                throw LensOCRError.invalidImage
            }
            let orientation = CGImagePropertyOrientation(image.imageOrientation)
            let handler: VNImageRequestHandler
            if let cgImage = image.cgImage {
                handler = VNImageRequestHandler(cgImage: cgImage, orientation: orientation, options: [:])
            } else if let ciImage = image.ciImage {
                handler = VNImageRequestHandler(ciImage: ciImage, orientation: orientation, options: [:])
            } else {
                throw LensOCRError.invalidImage
            }

            let request = VNRecognizeTextRequest()
            request.recognitionLevel = .accurate
            request.automaticallyDetectsLanguage = true
            request.usesLanguageCorrection = true

            do {
                try handler.perform([request])
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                Log.capture.error("lens vision ocr failed", .code("lens.ocr.recognitionFailed"))
                throw LensOCRError.recognitionFailed
            }

            try cancellation.check()
            let observations = request.results ?? []
            let lines: [LensOCRLine] = observations.compactMap { observation in
                guard let candidate = observation.topCandidates(1).first else { return nil }
                let trimmed = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !trimmed.isEmpty else { return nil }
                return LensOCRLine(text: trimmed, boundingBox: observation.boundingBox)
            }
            let fullText = lines.map(\.text).joined(separator: "\n")
            return LensOCRPage(pageIndex: pageIndex, lines: lines, fullText: fullText)
        }
    }

    static func rasterizePDFPage(_ pdfPage: PDFPage) -> UIImage? {
        guard let cgPage = pdfPage.pageRef else { return nil }
        let cropRect = pdfPage.bounds(for: .cropBox)
        let box: CGPDFBox
        let rawBounds: CGRect
        if cropRect.width > 0, cropRect.height > 0 {
            box = .cropBox
            rawBounds = cropRect
        } else {
            box = .mediaBox
            rawBounds = pdfPage.bounds(for: .mediaBox)
        }
        guard rawBounds.width > 0, rawBounds.height > 0 else { return nil }

        let rotation = ((pdfPage.rotation % 360) + 360) % 360
        let isSwapped = rotation == 90 || rotation == 270
        let displaySize = isSwapped
            ? CGSize(width: rawBounds.height, height: rawBounds.width)
            : rawBounds.size
        let longEdge = max(displaySize.width, displaySize.height)
        guard longEdge > 0 else { return nil }

        let scale = maxPDFRenderLongEdge / longEdge
        let pixelSize = CGSize(
            width: max(1, (displaySize.width * scale).rounded()),
            height: max(1, (displaySize.height * scale).rounded())
        )
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        format.preferredRange = .standard
        let renderer = UIGraphicsImageRenderer(size: pixelSize, format: format)
        return renderer.image { rendererContext in
            UIColor.white.setFill()
            rendererContext.fill(CGRect(origin: .zero, size: pixelSize))
            let cgContext = rendererContext.cgContext
            cgContext.saveGState()
            cgContext.translateBy(x: 0, y: pixelSize.height)
            cgContext.scaleBy(x: scale, y: -scale)
            let drawingTransform = cgPage.getDrawingTransform(
                box,
                rect: CGRect(origin: .zero, size: displaySize),
                rotate: 0,
                preserveAspectRatio: true
            )
            cgContext.concatenate(drawingTransform)
            cgContext.drawPDFPage(cgPage)
            cgContext.restoreGState()
        }
    }
}

private extension CGImagePropertyOrientation {
    init(_ orientation: UIImage.Orientation) {
        switch orientation {
        case .up: self = .up
        case .down: self = .down
        case .left: self = .left
        case .right: self = .right
        case .upMirrored: self = .upMirrored
        case .downMirrored: self = .downMirrored
        case .leftMirrored: self = .leftMirrored
        case .rightMirrored: self = .rightMirrored
        @unknown default: self = .up
        }
    }
}
