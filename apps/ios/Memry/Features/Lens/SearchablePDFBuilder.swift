import CoreText
import Foundation
import UIKit

/// Builds standard multi-page PDFs from scanned images with an embedded
/// invisible OCR text layer (`CGTextDrawingMode.invisible`) aligned to each
/// recognized line's bounding box.
enum SearchablePDFBuilder {
    /// 72-DPI point cap on the longest edge so high-DPI camera scans open at
    /// comfortable page sizes while preserving exact aspect ratio.
    static let maxPageLongEdge: CGFloat = 1650
    /// Pixel cap on the embedded scan bitmap (~220-300 DPI for US Letter/A4),
    /// keeping multi-page 12MP scans compact without sacrificing legibility.
    static let maxImagePixelLongEdge: CGFloat = 2400
    /// JPEG compression quality embedded via `/DCTDecode` passthrough.
    static let jpegCompressionQuality: CGFloat = 0.82
    /// One fixed Base-14 reference font scaled per line via CTM so multi-page
    /// scans do not embed a separate `.SFUI` font subset per distinct height.
    private static let referenceFont: UIFont =
        UIFont(name: "Helvetica", size: 12) ?? UIFont.systemFont(ofSize: 12)

    private struct PageEntry {
        let index: Int
        let image: UIImage
        let bounds: CGRect
    }

    /// Synchronously builds a PDF from scanned images and precomputed OCR pages.
    /// Pages with missing or empty OCR lines are emitted as image-only pages.
    /// Returns `nil` when `pages` has no valid images or the current task is cancelled.
    static func build(pages: [UIImage], ocrPages: [LensOCRPage]) -> Data? {
        guard !Task.isCancelled else { return nil }
        let validPages: [PageEntry] = pages.enumerated().compactMap { index, image in
            guard let bounds = pageBounds(for: image) else { return nil }
            return PageEntry(index: index, image: image, bounds: bounds)
        }
        guard let first = validPages.first else { return nil }

        var ocrByIndex: [Int: LensOCRPage] = [:]
        ocrByIndex.reserveCapacity(ocrPages.count)
        for ocrPage in ocrPages where ocrByIndex[ocrPage.pageIndex] == nil {
            ocrByIndex[ocrPage.pageIndex] = ocrPage
        }

        var cancelled = false
        let renderer = UIGraphicsPDFRenderer(bounds: first.bounds)
        let pdfData = renderer.pdfData { rendererContext in
            for entry in validPages {
                if Task.isCancelled {
                    cancelled = true
                    return
                }
                autoreleasepool {
                    rendererContext.beginPage(withBounds: entry.bounds, pageInfo: [:])
                    let cgContext = rendererContext.cgContext
                    if let cgImage = compressedJPEGImage(for: entry.image) {
                        cgContext.saveGState()
                        // Native PDF coordinates (bottom-left origin, Y pointing up).
                        cgContext.translateBy(x: 0, y: entry.bounds.height)
                        cgContext.scaleBy(x: 1, y: -1)
                        cgContext.draw(cgImage, in: entry.bounds)
                        cgContext.restoreGState()
                    } else {
                        // Fallback in UIGraphicsPDFRenderer's flipped UIKit coordinates.
                        entry.image.draw(in: entry.bounds)
                    }
                    if let ocrPage = ocrByIndex[entry.index], !ocrPage.lines.isEmpty {
                        cgContext.saveGState()
                        cgContext.translateBy(x: 0, y: entry.bounds.height)
                        cgContext.scaleBy(x: 1, y: -1)
                        drawInvisibleText(ocrPage.lines, in: entry.bounds, context: cgContext)
                        cgContext.restoreGState()
                    }
                }
            }
        }
        return cancelled ? nil : pdfData
    }

    /// Runs OCR and builds a searchable PDF off the main actor.
    /// Returns `nil` when `pages` is empty or the calling task is cancelled.
    /// If OCR fails for a non-cancellation reason, falls back to an image-only
    /// PDF so the user's scanned pages are not lost.
    static func build(
        pages: [UIImage],
        recognizer: any LensTextRecognizing = VisionLensOCR()
    ) async -> (data: Data, ocr: LensOCRDocument)? {
        guard !pages.isEmpty, !Task.isCancelled else { return nil }

        let ocrDocument: LensOCRDocument
        do {
            ocrDocument = try await recognizer.recognize(images: pages, onProgress: nil)
        } catch is CancellationError {
            return nil
        } catch {
            Log.capture.error(
                "searchable pdf ocr failed; falling back to image-only pdf",
                .code("lens.pdf.ocrFallback")
            )
            ocrDocument = LensOCRDocument(pages: [])
        }

        guard !Task.isCancelled else { return nil }
        let renderTask = Task.detached(priority: .userInitiated) {
            build(pages: pages, ocrPages: ocrDocument.pages)
        }
        let pdfData = await withTaskCancellationHandler {
            await renderTask.value
        } onCancel: {
            renderTask.cancel()
        }
        guard !Task.isCancelled, let pdfData else { return nil }
        return (pdfData, ocrDocument)
    }

    /// Computes normalized 72-DPI PDF page bounds capped at `maxPageLongEdge`.
    static func pageBounds(for image: UIImage) -> CGRect? {
        let size = image.size
        guard size.width > 0, size.height > 0, size.width.isFinite, size.height.isFinite else {
            return nil
        }
        let longEdge = max(size.width, size.height)
        let scale = longEdge > maxPageLongEdge ? maxPageLongEdge / longEdge : 1
        let width = max(1, (size.width * scale).rounded())
        let height = max(1, (size.height * scale).rounded())
        return CGRect(x: 0, y: 0, width: width, height: height)
    }

    private static func compressedJPEGImage(for image: UIImage) -> CGImage? {
        let prepared = uprightBoundedImage(for: image)
        guard let jpegData = prepared.jpegData(compressionQuality: jpegCompressionQuality),
              let provider = CGDataProvider(data: jpegData as CFData),
              let jpegCGImage = CGImage(
                  jpegDataProviderSource: provider,
                  decode: nil,
                  shouldInterpolate: true,
                  intent: .defaultIntent
              )
        else {
            return prepared.cgImage
        }
        return jpegCGImage
    }

    private static func uprightBoundedImage(for image: UIImage) -> UIImage {
        let pixelWidth = image.size.width * image.scale
        let pixelHeight = image.size.height * image.scale
        let longEdge = max(pixelWidth, pixelHeight)
        guard longEdge > 0 else { return image }

        if image.imageOrientation == .up, longEdge <= maxImagePixelLongEdge {
            return image
        }

        let scale = longEdge > maxImagePixelLongEdge ? maxImagePixelLongEdge / longEdge : 1
        let targetSize = CGSize(
            width: max(1, (pixelWidth * scale).rounded()),
            height: max(1, (pixelHeight * scale).rounded())
        )
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        format.preferredRange = .standard
        let renderer = UIGraphicsImageRenderer(size: targetSize, format: format)
        return renderer.image { rendererContext in
            UIColor.white.setFill()
            rendererContext.fill(CGRect(origin: .zero, size: targetSize))
            image.draw(in: CGRect(origin: .zero, size: targetSize))
        }
    }

    private static func drawInvisibleText(
        _ lines: [LensOCRLine],
        in pageBounds: CGRect,
        context: CGContext
    ) {
        context.saveGState()
        context.setTextDrawingMode(.invisible)
        for line in lines {
            drawInvisibleLine(line, in: pageBounds, context: context)
        }
        context.restoreGState()
    }

    private static func drawInvisibleLine(
        _ line: LensOCRLine,
        in pageBounds: CGRect,
        context: CGContext
    ) {
        let trimmed = line.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let box = line.boundingBox
        guard box.minX.isFinite, box.minY.isFinite,
              box.width.isFinite, box.height.isFinite,
              box.width > 0, box.height > 0
        else { return }
        let clamped = box.intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
        guard !clamped.isNull, clamped.width > 0, clamped.height > 0 else { return }

        let lineRect = CGRect(
            x: clamped.minX * pageBounds.width,
            y: clamped.minY * pageBounds.height,
            width: clamped.width * pageBounds.width,
            height: clamped.height * pageBounds.height
        )
        guard lineRect.width > 0, lineRect.height > 0 else { return }

        let attributed = NSAttributedString(
            string: trimmed,
            attributes: [.font: referenceFont]
        )
        let ctLine = CTLineCreateWithAttributedString(attributed)
        var ascent: CGFloat = 0
        var descent: CGFloat = 0
        var leading: CGFloat = 0
        let measuredWidth = CGFloat(CTLineGetTypographicBounds(ctLine, &ascent, &descent, &leading))
        let glyphHeight = ascent + descent
        guard measuredWidth > 0, glyphHeight > 0 else { return }

        let scaleY = min(max(lineRect.height / glyphHeight, 0.05), 200)
        let scaleX = min(max(lineRect.width / measuredWidth, 0.1 * scaleY), 10 * scaleY)
        let baselineY = lineRect.minY + descent * scaleY
        context.saveGState()
        context.translateBy(x: lineRect.minX, y: baselineY)
        context.scaleBy(x: scaleX, y: scaleY)
        context.textMatrix = .identity
        CTLineDraw(ctLine, context)
        context.restoreGState()
    }
}
