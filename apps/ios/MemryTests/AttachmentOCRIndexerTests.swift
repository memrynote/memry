import Foundation
import MemryCore
import PDFKit
import Synchronization
import Testing
import UIKit

@testable import Memry

// #5980. The background attachment text indexer against an in-memory
// `index.db` stand-in and a scripted recognizer, over real PDF and image files
// on disk. The real core and real Vision run in
// `AttachmentOCRIntegrationTests`.

@MainActor
@Suite("#5980 the attachment text indexer")
struct AttachmentOCRIndexerTests {
    let clock = OCRClock()
    let store: OCRStoreFake
    let recognizer = ScriptedRecognizer()
    let directory: URL
    let note = FileTextOwner.note(id: "n1")

    init() throws {
        store = OCRStoreFake(clock: clock)
        directory = try OCRFixtures.directory()
    }

    private func pass(appVersion: String = "1.0+1", heat: HeatFlag = HeatFlag()) -> AttachmentOCRPass {
        let clock = clock
        return AttachmentOCRPass(
            store: store, recognizer: recognizer, appVersion: appVersion,
            now: { clock.now }, thermalState: { heat.state.withLock { $0 } }
        )
    }

    private func run(_ pass: AttachmentOCRPass) async {
        await pass.run {}
    }

    private func use(_ records: IndexableAttachmentRecord...) {
        store.state.withLock { $0.records = records }
    }

    @Test func aSearchablePDFIsReadFromItsTextLayerWithoutVision() async throws {
        let pdf = try OCRFixtures.textPDF(pages: 2, in: directory)
        use(OCRFixtures.record(pdf, owner: note, mime: "application/pdf"))

        await run(pass())

        #expect(recognizer.calls.withLock { $0 } == 0)
        #expect(store.events == [
            "reset text.pdf",
            "save text.pdf 1 pdfText", "refresh n1",
            "save text.pdf 2 pdfText", "refresh n1",
            "finish text.pdf done 2"
        ])
    }

    @Test func aRasterPDFGoesThroughVisionAndFlushesAtPagesOneTwoFourEightAndTheLast() async throws {
        let pdf = try OCRFixtures.rasterPDF(pages: 9, in: directory)
        use(OCRFixtures.record(pdf, owner: note, mime: "application/pdf"))
        let index = VaultSearchIndex(search: NoReindexSearch())
        let indexer = AttachmentOCRIndexer(pass: pass(), debounce: .zero) { index.attachmentTextLanded() }

        indexer.schedule()
        await indexer.settle()

        #expect(recognizer.calls.withLock { $0 } == 9)
        let flushedAfter = store.events.enumerated().compactMap { offset, event in
            event == "refresh n1" ? store.events[offset - 1] : nil
        }
        #expect(flushedAfter == [1, 2, 4, 8, 9].map { "save raster.pdf \($0) ocr" })
        #expect(store.events.last == "finish raster.pdf done 9")
        // Each flush tells the index owner, which re-reads without reindexing,
        // and leaves `reindexed` (the indexer's trigger) alone.
        #expect(indexer.flushes == 5)
        #expect(index.completed == 5)
        #expect(index.reindexed == 0)
    }

    @Test func anImageIsReadByVisionAsOnePart() async throws {
        let png = try OCRFixtures.png(in: directory)
        use(OCRFixtures.record(png, owner: .inbox(id: "i1"), mime: "image/png"))

        await run(pass())

        #expect(recognizer.calls.withLock { $0 } == 1)
        #expect(store.events == ["reset photo.png", "save photo.png 1 ocr", "refresh i1", "finish photo.png done 1"])
    }

    @Test func unchangedBytesAreSkippedAndChangedBytesReadAgain() async throws {
        let png = try OCRFixtures.png(in: directory)
        use(OCRFixtures.record(png, owner: note, mime: "image/png"))
        await run(pass())
        store.clearEvents()

        await run(pass())
        #expect(store.events.isEmpty)
        #expect(recognizer.calls.withLock { $0 } == 1)

        use(OCRFixtures.record(png, owner: note, mime: "image/png", modifiedMs: 2_000))
        await run(pass())
        #expect(store.events.first == "reset photo.png")
        #expect(recognizer.calls.withLock { $0 } == 2)
    }

    @Test func aFailedFileWaitsADayOrANewAppVersion() async throws {
        let png = try OCRFixtures.png(in: directory)
        use(OCRFixtures.record(png, owner: note, mime: "image/png"))
        recognizer.mode.withLock { $0 = .fail }
        await run(pass())
        #expect(store.job(note, "photo.png")?.status == .failed)
        #expect(store.parts(note, "photo.png") == [1: .unreadable])
        store.clearEvents()

        clock.advance(by: 23 * 60 * 60)
        await run(pass())
        #expect(store.events.isEmpty)

        await run(pass(appVersion: "1.0+2"))
        #expect(store.events.first == "retry photo.png")
        #expect(store.job(note, "photo.png")?.appVersion == "1.0+2")
        store.clearEvents()

        clock.advance(by: 24 * 60 * 60)
        recognizer.mode.withLock { $0 = .text("now readable") }
        await run(pass(appVersion: "1.0+2"))
        #expect(store.events == ["retry photo.png", "save photo.png 1 ocr", "refresh n1", "finish photo.png done 1"])
    }

    /// #6077: a done PDF whose page 2 Vision failed on, as a pass leaves it.
    private func doneWithUnreadablePage() async throws {
        let pdf = try OCRFixtures.rasterPDF(pages: 3, in: directory)
        let record = OCRFixtures.record(pdf, owner: note, mime: "application/pdf")
        use(record)
        let signature = "\(record.sizeBytes):\(record.modifiedMs)"
        try await store.reset(owner: note, source: "raster.pdf", signature: signature, appVersion: "1.0+1")
        try await store.savePart(owner: note, source: "raster.pdf", part: 1, method: .ocr, text: "one")
        try await store.savePart(owner: note, source: "raster.pdf", part: 2, method: .unreadable, text: "")
        try await store.savePart(owner: note, source: "raster.pdf", part: 3, method: .ocr, text: "three")
        try await store.finish(owner: note, source: "raster.pdf", status: .done, pageCount: 3, error: nil)
        store.clearEvents()
    }

    @Test func aDoneFileWithAnUnreadablePageReadsThatPageAgainADayLater() async throws {
        try await doneWithUnreadablePage()

        clock.advance(by: 23 * 60 * 60)
        await run(pass())
        #expect(store.events.isEmpty)

        clock.advance(by: 60 * 60)
        await run(pass())
        #expect(recognizer.calls.withLock { $0 } == 1)
        #expect(store.events == [
            "has unreadable raster.pdf", "retry raster.pdf",
            "save raster.pdf 2 ocr", "refresh n1", "finish raster.pdf done 3"
        ])
        #expect(store.parts(note, "raster.pdf") == [1: .ocr, 2: .ocr, 3: .ocr])
        store.clearEvents()

        clock.advance(by: 24 * 60 * 60)
        await run(pass())
        #expect(store.events == ["has unreadable raster.pdf"])
    }

    @Test func aDoneFileWithAnUnreadablePageReadsThatPageAgainUnderANewAppVersion() async throws {
        try await doneWithUnreadablePage()

        await run(pass(appVersion: "1.0+2"))

        #expect(recognizer.calls.withLock { $0 } == 1)
        #expect(store.events.prefix(3) == ["has unreadable raster.pdf", "retry raster.pdf", "save raster.pdf 2 ocr"])
        #expect(store.job(note, "raster.pdf")?.appVersion == "1.0+2")
        #expect(store.job(note, "raster.pdf")?.status == .done)
    }

    @Test func aDoneFileWithEveryPageReadWaitsForNewBytesEvenUnderANewAppVersion() async throws {
        let png = try OCRFixtures.png(in: directory)
        use(OCRFixtures.record(png, owner: note, mime: "image/png"))
        await run(pass())
        store.clearEvents()

        clock.advance(by: 48 * 60 * 60)
        await run(pass(appVersion: "1.0+2"))

        #expect(store.events == ["has unreadable photo.png"])
        #expect(recognizer.calls.withLock { $0 } == 1)
    }

    @Test func threeUnreadablePagesInARowFailTheFileAndTheNextFileStillRuns() async throws {
        let pdf = try OCRFixtures.rasterPDF(pages: 5, in: directory)
        let png = try OCRFixtures.png(in: directory)
        use(
            OCRFixtures.record(pdf, owner: note, mime: "application/pdf"),
            OCRFixtures.record(png, owner: .note(id: "n2"), mime: "image/png")
        )
        recognizer.mode.withLock { $0 = .fail }

        await run(pass())

        #expect(store.parts(note, "raster.pdf") == [1: .unreadable, 2: .unreadable, 3: .unreadable])
        #expect(store.job(note, "raster.pdf")?.status == .failed)
        #expect(store.job(note, "raster.pdf")?.pageCount == 5)
        #expect(store.events.contains("finish raster.pdf failed 5"))
        #expect(store.job(.note(id: "n2"), "photo.png")?.status == .failed)
        #expect(recognizer.calls.withLock { $0 } == 4)
    }

    /// #6084: on retry, unreadable pages split by stored readable pages are
    /// not in a row, so the pass reaches the pages the first one never read.
    @Test func aRetryCountsOnlyAdjacentUnreadablePagesAsInARow() async throws {
        let pdf = try OCRFixtures.rasterPDF(pages: 9, in: directory)
        use(OCRFixtures.record(pdf, owner: note, mime: "application/pdf"))
        recognizer.mode.withLock { $0 = .failOn(calls: [2, 4, 6, 7, 8]) }
        await run(pass())
        #expect(store.job(note, "raster.pdf")?.status == .failed)
        #expect(store.parts(note, "raster.pdf").count == 8)

        // The retry reads pages 2, 4, 6, 7, 8 and 9 as calls 9 to 14.
        recognizer.mode.withLock { $0 = .failOn(calls: [9, 10, 11]) }
        await run(pass(appVersion: "1.0+2"))

        #expect(recognizer.calls.withLock { $0 } == 14)
        #expect(store.job(note, "raster.pdf")?.status == .done)
        #expect(store.parts(note, "raster.pdf") == [
            1: .ocr, 2: .unreadable, 3: .ocr, 4: .unreadable, 5: .ocr,
            6: .unreadable, 7: .ocr, 8: .ocr, 9: .ocr
        ])
    }

    @Test func aCancelStopsMidFileAndTheNextPassResumesAtTheUnreadPage() async throws {
        let pdf = try OCRFixtures.rasterPDF(pages: 3, in: directory)
        use(OCRFixtures.record(pdf, owner: note, mime: "application/pdf"))
        recognizer.mode.withLock { $0 = .holdFrom(call: 2) }
        let indexer = AttachmentOCRIndexer(pass: pass(), debounce: .zero) {}

        indexer.schedule()
        while recognizer.calls.withLock({ $0 }) < 2 { try await Task.sleep(for: .milliseconds(5)) }
        indexer.cancel()
        await indexer.settle()

        #expect(store.parts(note, "raster.pdf") == [1: .ocr])
        #expect(store.job(note, "raster.pdf")?.status == .pending)
        #expect(!store.events.contains { $0.hasPrefix("finish") })

        recognizer.mode.withLock { $0 = .text("rest") }
        store.clearEvents()
        indexer.schedule()
        await indexer.settle()
        #expect(store.events == [
            "save raster.pdf 2 ocr", "refresh n1",
            "save raster.pdf 3 ocr", "refresh n1",
            "finish raster.pdf done 3"
        ])
        #expect(recognizer.calls.withLock { $0 } == 4)
    }

    @Test func inTheBackgroundNoTriggerStartsAPassUntilTheAppIsActiveAgain() async throws {
        let png = try OCRFixtures.png(in: directory)
        use(OCRFixtures.record(png, owner: note, mime: "image/png"))
        let indexer = AttachmentOCRIndexer(pass: pass(), debounce: .zero) {}

        indexer.suspend()
        // A finished reindex, a sync pass, a landed attachment or a cooler
        // device all schedule.
        indexer.schedule()
        indexer.schedule()
        await indexer.settle()
        #expect(recognizer.calls.withLock { $0 } == 0)
        #expect(store.events.isEmpty)

        indexer.resume()
        await indexer.settle()
        #expect(store.events.last == "finish photo.png done 1")
    }

    @Test func aHotDevicePausesThePassUntilItCools() async throws {
        let png = try OCRFixtures.png(in: directory)
        use(OCRFixtures.record(png, owner: note, mime: "image/png"))
        let heat = HeatFlag(.critical)
        let pass = pass(heat: heat)

        await run(pass)
        #expect(store.events.isEmpty)

        heat.state.withLock { $0 = .fair }
        await run(pass)
        #expect(store.events.last == "finish photo.png done 1")
    }

    @Test func aPartOverTheCoreLimitIsUnreadableInsteadOfStoppingEveryPass() async throws {
        let png = try OCRFixtures.png(in: directory)
        let next = try OCRFixtures.png(in: directory, named: "next.png")
        use(
            OCRFixtures.record(png, owner: note, mime: "image/png"),
            OCRFixtures.record(next, owner: note, mime: "image/png")
        )
        recognizer.mode.withLock { $0 = .text(String(repeating: "a", count: 4 * 1024 * 1024 + 1)) }

        await run(pass())

        #expect(store.parts(note, "photo.png") == [1: .unreadable])
        #expect(store.job(note, "photo.png")?.status == .failed)
        #expect(store.job(note, "next.png")?.status == .failed)
    }

    @Test func aResumedJobWhosePagesWereNeverFlushedRefreshesTheRow() async throws {
        let pdf = try OCRFixtures.rasterPDF(pages: 3, in: directory)
        let record = OCRFixtures.record(pdf, owner: note, mime: "application/pdf")
        use(record)
        let signature = "\(record.sizeBytes):\(record.modifiedMs)"
        try await store.reset(owner: note, source: "raster.pdf", signature: signature, appVersion: "1.0+1")
        for part: UInt32 in 1 ... 3 {
            try await store.savePart(owner: note, source: "raster.pdf", part: part, method: .ocr, text: "saved")
        }
        store.clearEvents()

        await run(pass())

        #expect(recognizer.calls.withLock { $0 } == 0)
        #expect(store.events == ["refresh n1", "finish raster.pdf done 3"])
    }

    @Test func theCoreTimestampParsesForTheRetryClock() async {
        let job = FileTextJobRecord(
            owner: note, source: "a.pdf", signature: "1:1", status: .failed, pageCount: nil, error: nil,
            appVersion: "v", updatedAt: "2026-01-14T12:00:00.000Z", ocrLanguages: nil
        )
        let failedAt = Date(timeIntervalSince1970: 1_768_392_000)
        func plan(_ job: FileTextJobRecord, signature: String = "1:1", now: Date, unreadable: Bool = false) async
            -> AttachmentOCRPlan {
            await AttachmentOCRPlan.of(job, signature: signature, appVersion: "v", now: now) { unreadable }
        }
        #expect(await plan(job, now: failedAt + 60) == .skip)
        #expect(await plan(job, now: failedAt + 86_400) == .retry)
        #expect(await plan(job, signature: "2:1", now: failedAt) == .start)

        var done = job
        done.status = .done
        #expect(await plan(done, now: failedAt + 60, unreadable: true) == .skip)
        #expect(await plan(done, now: failedAt + 86_400, unreadable: true) == .retry)
        #expect(await plan(done, now: failedAt + 86_400, unreadable: false) == .skip)
    }
}
