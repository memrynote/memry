import Foundation
import PDFKit
import Testing
import UIKit

@testable import Memry

private struct FailingLensRecognizer: LensTextRecognizing {
    let error: any Error

    func recognize(image: UIImage) async throws -> LensOCRPage { throw error }
    func recognize(
        images: [UIImage],
        onProgress: (@Sendable (Int, Int) -> Void)?
    ) async throws -> LensOCRDocument { throw error }
    func recognize(pdfAt url: URL, maxPages: Int?) async throws -> [LensOCRPage] { throw error }
}

struct SearchablePDFBuilderTests {
    @Test func buildsMultiPageSearchablePDFWithFindableTextOnEachPage() async throws {
        let page0 = Self.renderTextImage(
            lines: ["Project Lighthouse Charter", "Phase One Complete"],
            size: CGSize(width: 1200, height: 800)
        )
        let page1 = Self.renderTextImage(
            lines: ["Milestone Verification Summary", "Archive Ready 2026"],
            size: CGSize(width: 1200, height: 800)
        )

        let built = try #require(await SearchablePDFBuilder.build(pages: [page0, page1]))
        let document = try #require(PDFDocument(data: built.data))

        #expect(document.pageCount == 2)
        let fullString = document.string ?? ""
        #expect(fullString.localizedCaseInsensitiveContains("Lighthouse"))
        #expect(fullString.localizedCaseInsensitiveContains("Milestone"))

        let page0Matches = document.findString("Lighthouse", withOptions: .caseInsensitive)
        #expect(!page0Matches.isEmpty)
        #expect(page0Matches.first?.pages.first == document.page(at: 0))

        let page1Matches = document.findString("Milestone", withOptions: .caseInsensitive)
        #expect(!page1Matches.isEmpty)
        #expect(page1Matches.first?.pages.first == document.page(at: 1))
    }

    @Test func invisibleTextAlignsToBoundingBoxesWithoutVisibleInk() throws {
        let whitePage = Self.solidImage(color: .white, size: CGSize(width: 600, height: 800))
        let ocrPage = LensOCRPage(
            pageIndex: 0,
            lines: [
                LensOCRLine(
                    text: "HEADERALPHA",
                    boundingBox: CGRect(x: 0.1, y: 0.80, width: 0.6, height: 0.08)
                ),
                LensOCRLine(
                    text: "FOOTEROMEGA",
                    boundingBox: CGRect(x: 0.1, y: 0.10, width: 0.6, height: 0.08)
                )
            ],
            fullText: "HEADERALPHA\nFOOTEROMEGA"
        )

        let data = try #require(SearchablePDFBuilder.build(pages: [whitePage], ocrPages: [ocrPage]))
        let document = try #require(PDFDocument(data: data))
        let pdfPage = try #require(document.page(at: 0))

        let headerSelection = try #require(
            document.findString("HEADERALPHA", withOptions: .caseInsensitive).first
        )
        let footerSelection = try #require(
            document.findString("FOOTEROMEGA", withOptions: .caseInsensitive).first
        )
        let headerBounds = headerSelection.bounds(for: pdfPage)
        let footerBounds = footerSelection.bounds(for: pdfPage)

        // Vision bottom-left Y maps directly into PDF bottom-left Y:
        // header (x=0.1..0.7, y=0.80..0.88) sits near the top, footer (y=0.10..0.18) near the bottom.
        #expect(headerBounds.midY > 550)
        #expect(footerBounds.midY < 250)
        #expect(headerBounds.midY > footerBounds.midY)
        // Horizontal stretch fits the full line inside its bounding box (x=60..420) without clipping.
        #expect(abs(headerBounds.minX - 60) < 20)
        #expect(abs(headerBounds.maxX - 420) < 30)

        // Rendering the PDF page must stay pure white: the text layer is invisible.
        let rendered = try #require(Self.renderPDFPage(pdfPage, size: CGSize(width: 300, height: 400)))
        let headerPixel = try #require(Self.pixelRGBA(in: rendered, at: CGPoint(x: 100, y: 64)))
        let footerPixel = try #require(Self.pixelRGBA(in: rendered, at: CGPoint(x: 100, y: 344)))
        #expect(headerPixel.red >= 250 && headerPixel.green >= 250 && headerPixel.blue >= 250)
        #expect(footerPixel.red >= 250 && footerPixel.green >= 250 && footerPixel.blue >= 250)
    }

    @Test func varyingHeightOCRLinesAvoidFontSubsetBloatAndKeepAccurateBounds() throws {
        let pageSize = CGSize(width: 600, height: 800)
        let pages = (0..<5).map { _ in Self.solidImage(color: .white, size: pageSize) }
        let ocrPages: [LensOCRPage] = (0..<5).map { pageIndex in
            // 15 lines per page with distinct heights so per-height font embedding
            // would emit dozens of separate font subsets and balloon PDF size.
            let lines: [LensOCRLine] = (0..<15).map { lineIndex in
                let height = 0.015 + CGFloat(lineIndex) * 0.0033 + CGFloat(pageIndex) * 0.0007
                let minY = 0.05 + CGFloat(lineIndex) * 0.06
                return LensOCRLine(
                    text: "Page\(pageIndex)Line\(lineIndex) UniqueToken\(pageIndex)_\(lineIndex)",
                    boundingBox: CGRect(x: 0.08, y: minY, width: 0.72, height: height)
                )
            }
            return LensOCRPage(
                pageIndex: pageIndex,
                lines: lines,
                fullText: lines.map(\.text).joined(separator: "\n")
            )
        }

        let pdfData = try #require(SearchablePDFBuilder.build(pages: pages, ocrPages: ocrPages))
        let document = try #require(PDFDocument(data: pdfData))
        #expect(document.pageCount == 5)

        // One shared Base-14 reference font with CTM X/Y scaling keeps 75 distinct-height
        // OCR lines across 5 white pages compact (~24 KB and <= 2 /BaseFont entries vs
        // ~191 KB and 60 /BaseFont subsets with per-height font embedding).
        #expect(pdfData.count < 60_000)
        let baseFontMarker = Data("/BaseFont".utf8)
        var baseFontCount = 0
        var searchStart = pdfData.startIndex
        while let range = pdfData.range(of: baseFontMarker, in: searchStart..<pdfData.endIndex) {
            baseFontCount += 1
            searchStart = range.upperBound
        }
        #expect(baseFontCount >= 1 && baseFontCount <= 2)

        for pageIndex in 0..<5 {
            let pdfPage = try #require(document.page(at: pageIndex))
            let token = "UniqueToken\(pageIndex)_12"
            let matches = document.findString(token, withOptions: .caseInsensitive)
            let selection = try #require(matches.first)
            #expect(selection.pages.first == pdfPage)
            let bounds = selection.bounds(for: pdfPage)
            let expectedLine = ocrPages[pageIndex].lines[12].boundingBox
            let expectedMinY = expectedLine.minY * pageSize.height
            let expectedMaxY = expectedLine.maxY * pageSize.height
            #expect(bounds.midY >= expectedMinY - 15 && bounds.midY <= expectedMaxY + 15)
            #expect(bounds.minX >= 0 && bounds.maxX <= pageSize.width)
        }
    }

    @Test func embeddedPageImageRendersRightSideUpAndHandlesRotatedScan() async throws {
        let twoTone = Self.twoToneImage(
            top: .red,
            bottom: .blue,
            size: CGSize(width: 400, height: 600)
        )
        let data = try #require(SearchablePDFBuilder.build(pages: [twoTone], ocrPages: []))
        let document = try #require(PDFDocument(data: data))
        let pdfPage = try #require(document.page(at: 0))
        let rendered = try #require(Self.renderPDFPage(pdfPage, size: CGSize(width: 200, height: 300)))

        let topPixel = try #require(Self.pixelRGBA(in: rendered, at: CGPoint(x: 100, y: 50)))
        let bottomPixel = try #require(Self.pixelRGBA(in: rendered, at: CGPoint(x: 100, y: 250)))
        #expect(topPixel.red > 200 && topPixel.blue < 50)
        #expect(bottomPixel.blue > 200 && bottomPixel.red < 50)

        let uprightText = Self.renderTextImage(
            lines: ["ORIENTED PDF CHECK"],
            size: CGSize(width: 1200, height: 500)
        )
        let rotated = try #require(Self.rotatedRightImage(from: uprightText))
        let built = try #require(await SearchablePDFBuilder.build(pages: [rotated]))
        let rotatedDoc = try #require(PDFDocument(data: built.data))
        #expect(!rotatedDoc.findString("ORIENTED", withOptions: .caseInsensitive).isEmpty)
    }

    @Test func handlesEmptyInputBlankPagesAndInvalidBoundingBoxes() async throws {
        #expect(SearchablePDFBuilder.build(pages: [], ocrPages: []) == nil)
        #expect(await SearchablePDFBuilder.build(pages: []) == nil)

        let blank = Self.solidImage(color: .white, size: CGSize(width: 500, height: 700))
        let invalidOCR = LensOCRPage(
            pageIndex: 0,
            lines: [
                LensOCRLine(text: "ZeroBox", boundingBox: .zero),
                LensOCRLine(text: "NegativeBox", boundingBox: CGRect(x: 0.1, y: 0.1, width: -0.2, height: 0.1)),
                LensOCRLine(text: "NaNBox", boundingBox: CGRect(x: .nan, y: 0.1, width: 0.2, height: 0.1)),
                LensOCRLine(text: "OffPageBox", boundingBox: CGRect(x: 2.0, y: 2.0, width: 500, height: 500))
            ],
            fullText: ""
        )

        let data = try #require(SearchablePDFBuilder.build(pages: [blank], ocrPages: [invalidOCR]))
        let document = try #require(PDFDocument(data: data))
        #expect(document.pageCount == 1)
    }

    @Test func jpegCompressionKeepsFivePageTwelveMegapixelScanCompact() throws {
        // 5 pages at 4000x3000 (12MP) with realistic scanned-document detail
        // (paper shading + dense printed text blocks) so raw bitmap rendering
        // balloons while JPEG embedding stays compact.
        let pages = (0..<5).map { seed in
            Self.scannedDocumentImage(size: CGSize(width: 4000, height: 3000), seed: seed)
        }

        let compressed = try #require(SearchablePDFBuilder.build(pages: pages, ocrPages: []))
        let rawRenderer = UIGraphicsPDFRenderer(bounds: CGRect(origin: .zero, size: pages[0].size))
        let rawData = rawRenderer.pdfData { ctx in
            for page in pages {
                ctx.beginPage(withBounds: CGRect(origin: .zero, size: page.size), pageInfo: [:])
                page.draw(in: CGRect(origin: .zero, size: page.size))
            }
        }

        let document = try #require(PDFDocument(data: compressed))
        #expect(document.pageCount == 5)
        let firstBounds = try #require(document.page(at: 0)?.bounds(for: .mediaBox))
        #expect(max(firstBounds.width, firstBounds.height) <= SearchablePDFBuilder.maxPageLongEdge)
        // Confirm embedded images pass through as JPEG (/DCTDecode), not uncompressed bitmaps.
        #expect(compressed.range(of: Data("/DCTDecode".utf8)) != nil)
        // Compressed JPEG PDF must stay dramatically smaller than raw bitmap rendering.
        #expect(compressed.count < rawData.count / 2)
        #expect(compressed.count < 5_000_000)
    }

    @Test func attachmentPayloadScanPreservesContractAndFallsBackOnOCRError() async throws {
        let fixedDate = Date(timeIntervalSince1970: 0)
        #expect(AttachmentPayload.scan([], at: fixedDate) == nil)
        #expect(AttachmentPayload.searchableScan([], ocr: LensOCRDocument(pages: []), at: fixedDate) == nil)

        let sample = Self.renderTextImage(lines: ["Contract Check"], size: CGSize(width: 800, height: 400))
        let syncPayload = try #require(AttachmentPayload.scan([sample], at: fixedDate))
        #expect(syncPayload.filename == "scan-19700101T000000.pdf")
        #expect(syncPayload.mimeType == "application/pdf")
        #expect(PDFDocument(data: syncPayload.bytes)?.pageCount == 1)

        // Non-cancellation OCR failure must still produce a valid PDF so scans are not lost.
        let fallbackPayload = try #require(await AttachmentPayload.searchableScan(
            [sample],
            at: fixedDate,
            recognizer: FailingLensRecognizer(error: LensOCRError.recognitionFailed)
        ))
        #expect(fallbackPayload.filename == "scan-19700101T000000.pdf")
        #expect(fallbackPayload.mimeType == "application/pdf")
        #expect(PDFDocument(data: fallbackPayload.bytes)?.pageCount == 1)

        // Cancellation fails closed and returns nil.
        let cancelled = await AttachmentPayload.searchableScan(
            [sample],
            at: fixedDate,
            recognizer: FailingLensRecognizer(error: CancellationError())
        )
        #expect(cancelled == nil)
    }
}

private extension SearchablePDFBuilderTests {
    struct RGBA {
        let red: UInt8
        let green: UInt8
        let blue: UInt8
        let alpha: UInt8
    }

    static func renderTextImage(lines: [String], size: CGSize) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            let attrs: [NSAttributedString.Key: Any] = [
                .font: UIFont.systemFont(ofSize: 60, weight: .semibold),
                .foregroundColor: UIColor.black
            ]
            for (index, line) in lines.enumerated() {
                (line as NSString).draw(at: CGPoint(x: 80, y: 100 + CGFloat(index) * 110), withAttributes: attrs)
            }
        }
    }

    static func solidImage(color: UIColor, size: CGSize) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            color.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
        }
    }

    static func twoToneImage(top: UIColor, bottom: UIColor, size: CGSize) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            top.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: size.width, height: size.height / 2))
            bottom.setFill()
            ctx.fill(CGRect(x: 0, y: size.height / 2, width: size.width, height: size.height / 2))
        }
    }

    static func rotatedRightImage(from upright: UIImage) -> UIImage? {
        let size = upright.size
        let rawSize = CGSize(width: size.height, height: size.width)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let raw = UIGraphicsImageRenderer(size: rawSize, format: format).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: rawSize))
            ctx.cgContext.translateBy(x: rawSize.width / 2, y: rawSize.height / 2)
            ctx.cgContext.rotate(by: -.pi / 2)
            upright.draw(in: CGRect(x: -size.width / 2, y: -size.height / 2, width: size.width, height: size.height))
        }
        guard let cgImage = raw.cgImage else { return nil }
        return UIImage(cgImage: cgImage, scale: 1, orientation: .right)
    }

    static func scannedDocumentImage(size: CGSize, seed: Int) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        format.preferredRange = .standard
        return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            let cgContext = ctx.cgContext
            let colorSpace = CGColorSpaceCreateDeviceRGB()
            let topColor = UIColor(white: 0.96, alpha: 1).cgColor
            let bottomColor = UIColor(white: 0.86, alpha: 1).cgColor
            if let gradient = CGGradient(
                colorsSpace: colorSpace,
                colors: [topColor, bottomColor] as CFArray,
                locations: [0, 1]
            ) {
                cgContext.drawLinearGradient(
                    gradient,
                    start: .zero,
                    end: CGPoint(x: size.width, y: size.height),
                    options: []
                )
            }
            let attrs: [NSAttributedString.Key: Any] = [
                .font: UIFont.systemFont(ofSize: 48, weight: .regular),
                .foregroundColor: UIColor(white: 0.12, alpha: 1)
            ]
            for row in 0..<28 {
                let text = "Page \(seed + 1) Line \(row + 1): Quarterly architecture review and budget summary 2026"
                (text as NSString).draw(
                    at: CGPoint(x: 180, y: 180 + CGFloat(row) * 90),
                    withAttributes: attrs
                )
            }
        }
    }

    static func renderPDFPage(_ page: PDFPage, size: CGSize) -> UIImage? {
        guard let cgPage = page.pageRef else { return nil }
        let pageBounds = page.bounds(for: .mediaBox)
        guard pageBounds.width > 0, pageBounds.height > 0 else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            let cgContext = ctx.cgContext
            cgContext.saveGState()
            cgContext.translateBy(x: 0, y: size.height)
            cgContext.scaleBy(
                x: size.width / pageBounds.width,
                y: -(size.height / pageBounds.height)
            )
            cgContext.drawPDFPage(cgPage)
            cgContext.restoreGState()
        }
    }

    static func pixelRGBA(in image: UIImage, at point: CGPoint) -> RGBA? {
        guard let cgImage = image.cgImage else { return nil }
        let pixelX = Int(point.x)
        let pixelY = Int(point.y)
        guard pixelX >= 0, pixelY >= 0, pixelX < cgImage.width, pixelY < cgImage.height else {
            return nil
        }
        var pixel = [UInt8](repeating: 0, count: 4)
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
        guard let context = CGContext(
            data: &pixel,
            width: 1,
            height: 1,
            bitsPerComponent: 8,
            bytesPerRow: 4,
            space: colorSpace,
            bitmapInfo: bitmapInfo.rawValue
        ) else { return nil }
        context.draw(
            cgImage,
            in: CGRect(
                x: -CGFloat(pixelX),
                y: CGFloat(pixelY - cgImage.height + 1),
                width: CGFloat(cgImage.width),
                height: CGFloat(cgImage.height)
            )
        )
        return RGBA(red: pixel[0], green: pixel[1], blue: pixel[2], alpha: pixel[3])
    }
}
