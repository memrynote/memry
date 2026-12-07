import Foundation
import os
import PDFKit
import Synchronization
import Testing
import UIKit

@testable import Memry

struct LensOCRTests {
    @Test func recognizesPrintedWordsFromSyntheticImage() async throws {
        let image = Self.renderTextImage(
            lines: ["Invoice 2026", "Total Amount 450 USD"],
            size: CGSize(width: 1200, height: 600)
        )

        let page = try await VisionLensOCR().recognize(image: image)

        #expect(page.pageIndex == 0)
        #expect(!page.lines.isEmpty)
        #expect(page.fullText.localizedCaseInsensitiveContains("Invoice"))
        #expect(page.fullText.localizedCaseInsensitiveContains("2026"))
        #expect(page.fullText.localizedCaseInsensitiveContains("450"))
        for line in page.lines {
            #expect(line.boundingBox.width > 0)
            #expect(line.boundingBox.height > 0)
            #expect(line.boundingBox.minX >= 0 && line.boundingBox.maxX <= 1.01)
            #expect(line.boundingBox.minY >= 0 && line.boundingBox.maxY <= 1.01)
        }
    }

    @Test func recognizesMultiPageImagesReportsProgressAndExtractsTitle() async throws {
        let page0 = Self.renderTextImage(
            lines: ["Quarterly Budget Plan", "Revenue grew steadily"],
            size: CGSize(width: 1200, height: 600)
        )
        let page1 = Self.renderTextImage(
            lines: ["Appendix Notes", "Field verification complete"],
            size: CGSize(width: 1200, height: 600)
        )
        let progressLog = Mutex<[(Int, Int)]>([])

        let document = try await VisionLensOCR().recognize(images: [page0, page1]) { completed, total in
            progressLog.withLock { $0.append((completed, total)) }
        }

        #expect(document.pages.count == 2)
        #expect(document.pages.map(\.pageIndex) == [0, 1])
        let recorded = progressLog.withLock { $0 }
        #expect(recorded.count == 2)
        #expect(recorded[0] == (1, 2))
        #expect(recorded[1] == (2, 2))
        #expect(document.combinedText.localizedCaseInsensitiveContains("Quarterly"))
        #expect(document.combinedText.localizedCaseInsensitiveContains("Appendix"))
        #expect(document.suggestedTitle?.localizedCaseInsensitiveContains("Quarterly") == true)
    }

    @Test func suggestedTitleTrimsCapsAt80CharactersAndReturnsNilWhenBlank() {
        let longLine = "   " + String(repeating: "A", count: 120) + "   "
        let doc = LensOCRDocument(pages: [
            LensOCRPage(pageIndex: 0, lines: [
                LensOCRLine(text: "   ", boundingBox: .zero),
                LensOCRLine(text: longLine, boundingBox: .zero)
            ], fullText: longLine)
        ])
        #expect(doc.suggestedTitle == String(repeating: "A", count: 80))

        let blankDoc = LensOCRDocument(pages: [
            LensOCRPage(pageIndex: 0, lines: [], fullText: "  \n\t  ")
        ])
        #expect(blankDoc.suggestedTitle == nil)
        #expect(blankDoc.combinedText.isEmpty)
    }

    @Test func recognizesRotatedImageOrientations() async throws {
        let upright = Self.renderTextImage(
            lines: ["ROTATED SCAN TEST"],
            size: CGSize(width: 1200, height: 400)
        )
        let rightOriented = try #require(Self.orientedImage(from: upright, orientation: .right))
        let downOriented = try #require(Self.orientedImage(from: upright, orientation: .down))

        let rightPage = try await VisionLensOCR().recognize(image: rightOriented)
        #expect(rightPage.fullText.localizedCaseInsensitiveContains("ROTATED"))
        #expect(rightPage.fullText.localizedCaseInsensitiveContains("SCAN"))

        let downPage = try await VisionLensOCR().recognize(image: downOriented)
        #expect(downPage.fullText.localizedCaseInsensitiveContains("ROTATED"))
        #expect(downPage.fullText.localizedCaseInsensitiveContains("TEST"))
    }

    @Test func blankImageReturnsEmptyPageAndEmptyImageThrowsInvalidImage() async throws {
        let blank = Self.solidImage(color: .white, size: CGSize(width: 400, height: 400))
        let page = try await VisionLensOCR().recognize(image: blank)
        #expect(page.lines.isEmpty)
        #expect(page.fullText.isEmpty)

        await #expect(throws: LensOCRError.invalidImage) {
            try await VisionLensOCR().recognize(image: UIImage())
        }
    }

    @Test func recognizePDFUsesEmbeddedTextAndFallsBackToVisionForRasterPages() async throws {
        let blankImage = Self.solidImage(color: .white, size: CGSize(width: 600, height: 800))
        let rasterTextImage = Self.renderTextImage(
            lines: ["Scanned Bitmap Beta"],
            size: CGSize(width: 1200, height: 600)
        )
        let embeddedOCR = LensOCRPage(
            pageIndex: 0,
            lines: [LensOCRLine(
                text: "Embedded Layer Alpha",
                boundingBox: CGRect(x: 0.1, y: 0.7, width: 0.8, height: 0.1)
            )],
            fullText: "Embedded Layer Alpha"
        )
        let pdfData = try #require(SearchablePDFBuilder.build(
            pages: [blankImage, rasterTextImage],
            ocrPages: [embeddedOCR]
        ))
        let fileURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("lens-ocr-test-\(UUID().uuidString).pdf")
        try pdfData.write(to: fileURL)
        defer { try? FileManager.default.removeItem(at: fileURL) }

        let ocr = VisionLensOCR()
        let pages = try await ocr.recognize(pdfAt: fileURL)
        #expect(pages.count == 2)
        #expect(pages[0].fullText.contains("Embedded Layer Alpha"))
        #expect(pages[1].fullText.localizedCaseInsensitiveContains("Scanned"))
        #expect(pages[1].fullText.localizedCaseInsensitiveContains("Beta"))

        let limited = try await ocr.recognize(pdfAt: fileURL, maxPages: 1)
        #expect(limited.count == 1)
        #expect(limited[0].fullText.contains("Embedded Layer Alpha"))

        let zeroPages = try await ocr.recognize(pdfAt: fileURL, maxPages: 0)
        #expect(zeroPages.isEmpty)

        let missingURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("does-not-exist-\(UUID().uuidString).pdf")
        await #expect(throws: LensOCRError.unreadablePDF) {
            try await ocr.recognize(pdfAt: missingURL)
        }
    }

    @Test func recognizePDFThrowsUnreadablePDFForPasswordLockedDocument() async throws {
        let sample = Self.renderTextImage(
            lines: ["Confidential Page"],
            size: CGSize(width: 800, height: 400)
        )
        let rawData = try #require(SearchablePDFBuilder.build(pages: [sample], ocrPages: []))
        let sourceDoc = try #require(PDFDocument(data: rawData))
        let lockedURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("lens-ocr-locked-\(UUID().uuidString).pdf")
        let wrote = sourceDoc.write(to: lockedURL, withOptions: [
            .userPasswordOption: "memry-secret",
            .ownerPasswordOption: "memry-owner"
        ])
        #expect(wrote)
        defer { try? FileManager.default.removeItem(at: lockedURL) }

        let reopened = try #require(PDFDocument(url: lockedURL))
        #expect(reopened.isLocked)

        await #expect(throws: LensOCRError.unreadablePDF) {
            try await VisionLensOCR().recognize(pdfAt: lockedURL)
        }
    }

    @Test func cancellingRecognitionThrowsCancellationError() async {
        let pages = (0..<5).map { index in
            Self.renderTextImage(
                lines: ["Cancellation Page \(index)"],
                size: CGSize(width: 1200, height: 600)
            )
        }
        let completedCount = Mutex<Int>(0)
        let taskBox = Mutex<Task<LensOCRDocument, Error>?>(nil)

        let task = Task<LensOCRDocument, Error> {
            try await VisionLensOCR().recognize(images: pages) { completed, _ in
                completedCount.withLock { $0 = completed }
                if completed == 1 {
                    taskBox.withLock { $0?.cancel() }
                }
            }
        }
        taskBox.withLock { $0 = task }

        await #expect(throws: CancellationError.self) {
            _ = try await task.value
        }
        #expect(completedCount.withLock { $0 } < pages.count)
    }

    /// #7182: Vision blocks the thread it runs on and, while it runs, a GCD
    /// worker thread too. With more recognitions in flight than either shared
    /// pool has threads (the cooperative pool's one per core, GCD's cap on
    /// non-overcommit threads per process), other work must keep running while
    /// a recognition is blocked, and every recognition must finish.
    @Test(.timeLimit(.minutes(2)))
    func recognitionsBlockedPastThePoolWidthLeaveOtherTasksRunning() async throws {
        let count = max(ProcessInfo.processInfo.activeProcessorCount, try Self.gcdConstrainedThreadLimit()) + 2
        let image = Self.solidImage(color: .white, size: CGSize(width: 200, height: 200))
        let release = DispatchSemaphore(value: 0)
        let entered = OSAllocatedUnfairLock(initialState: 0)
        let starved = OSAllocatedUnfairLock(initialState: 0)

        try await withThrowingTaskGroup(of: Void.self) { group in
            for _ in 0..<count {
                group.addTask {
                    _ = try await VisionLensOCR().recognize(images: [image]) { _, _ in
                        entered.withLock { $0 += 1 }
                        if release.wait(timeout: .now() + 45) == .timedOut {
                            starved.withLock { $0 += 1 }
                        }
                    }
                }
            }
            group.addTask {
                while entered.withLock({ $0 }) == 0 {
                    try await Task.sleep(for: .milliseconds(10))
                }
                await withCheckedContinuation { ran in
                    DispatchQueue.global(qos: .userInitiated).async { ran.resume() }
                }
                for _ in 0..<count { release.signal() }
            }
            try await group.waitForAll()
        }

        #expect(starved.withLock { $0 } == 0)
    }

    // MARK: - Helpers

    /// GCD runs at most this many non-overcommit threads in a process, blocked
    /// ones included: 5 per core (`kern.wq_max_constrained_threads`).
    private static func gcdConstrainedThreadLimit() throws -> Int {
        var limit: Int32 = 0
        var size = MemoryLayout<Int32>.size
        try #require(sysctlbyname("kern.wq_max_constrained_threads", &limit, &size, nil, 0) == 0)
        return Int(limit)
    }

    private static func renderTextImage(lines: [String], size: CGSize) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let renderer = UIGraphicsImageRenderer(size: size, format: format)
        return renderer.image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            let attrs: [NSAttributedString.Key: Any] = [
                .font: UIFont.systemFont(ofSize: 64, weight: .semibold),
                .foregroundColor: UIColor.black
            ]
            for (index, line) in lines.enumerated() {
                let point = CGPoint(x: 80, y: 90 + CGFloat(index) * 110)
                (line as NSString).draw(at: point, withAttributes: attrs)
            }
        }
    }

    private static func solidImage(color: UIColor, size: CGSize) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            color.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
        }
    }

    /// Creates a `UIImage` whose raw pixel buffer is rotated opposite to
    /// `orientation` so the image displays upright only when `imageOrientation`
    /// is honored.
    private static func orientedImage(
        from upright: UIImage,
        orientation: UIImage.Orientation
    ) -> UIImage? {
        let size = upright.size
        let rawSize: CGSize
        let angle: CGFloat
        switch orientation {
        case .right:
            rawSize = CGSize(width: size.height, height: size.width)
            angle = -.pi / 2
        case .down:
            rawSize = size
            angle = .pi
        default:
            return upright
        }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let rawImage = UIGraphicsImageRenderer(size: rawSize, format: format).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: rawSize))
            ctx.cgContext.translateBy(x: rawSize.width / 2, y: rawSize.height / 2)
            ctx.cgContext.rotate(by: angle)
            upright.draw(in: CGRect(
                x: -size.width / 2,
                y: -size.height / 2,
                width: size.width,
                height: size.height
            ))
        }
        guard let cgImage = rawImage.cgImage else { return nil }
        return UIImage(cgImage: cgImage, scale: 1, orientation: orientation)
    }
}
