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

/// `index.db`'s jobs and parts, with every write in order.
final class OCRStoreFake: AttachmentOCRStoring, @unchecked Sendable {
    struct State {
        var records: [IndexableAttachmentRecord] = []
        var jobs: [String: FileTextJobRecord] = [:]
        var parts: [String: [UInt32: ExtractedTextMethod]] = [:]
        var events: [String] = []
    }

    let state = Mutex(State())
    let clock: OCRClock

    init(clock: OCRClock) { self.clock = clock }

    private static func key(_ owner: FileTextOwner, _ source: String) -> String { "\(owner)|\(source)" }

    var events: [String] { state.withLock { $0.events } }
    func job(_ owner: FileTextOwner, _ source: String) -> FileTextJobRecord? {
        state.withLock { $0.jobs[Self.key(owner, source)] }
    }
    func parts(_ owner: FileTextOwner, _ source: String) -> [UInt32: ExtractedTextMethod] {
        state.withLock { $0.parts[Self.key(owner, source)] ?? [:] }
    }
    func clearEvents() { state.withLock { $0.events = [] } }

    func indexableAttachments() async throws -> [IndexableAttachmentRecord] { state.withLock { $0.records } }

    func job(owner: FileTextOwner, source: String) async throws -> FileTextJobRecord? { job(owner, source) }

    func storedParts(owner: FileTextOwner, source: String) async throws -> [UInt32] {
        Array(parts(owner, source).keys).sorted()
    }

    func reset(owner: FileTextOwner, source: String, signature: String, appVersion: String) async throws {
        let stamp = clock.stamp()
        state.withLock {
            let key = Self.key(owner, source)
            $0.parts[key] = [:]
            $0.jobs[key] = FileTextJobRecord(
                owner: owner, source: source, signature: signature, status: .pending, pageCount: nil,
                error: nil, appVersion: appVersion, updatedAt: stamp, ocrLanguages: nil
            )
            $0.events.append("reset \(source)")
        }
    }

    func savePart(
        owner: FileTextOwner, source: String, part: UInt32, method: ExtractedTextMethod, text: String
    ) async throws {
        // As the core's `save_part` does.
        if text.utf8.count > 4 * 1024 * 1024 { throw StorageError.Failed(what: "part too large") }
        state.withLock {
            $0.parts[Self.key(owner, source), default: [:]][part] = method
            $0.events.append("save \(source) \(part) \(method)")
        }
    }

    func finish(
        owner: FileTextOwner, source: String, status: FileTextJobStatus, pageCount: UInt32?, error: String?
    ) async throws {
        let stamp = clock.stamp()
        state.withLock {
            let key = Self.key(owner, source)
            $0.jobs[key]?.status = status
            $0.jobs[key]?.pageCount = pageCount
            $0.jobs[key]?.error = error
            $0.jobs[key]?.updatedAt = stamp
            $0.events.append("finish \(source) \(status) \(pageCount.map(String.init) ?? "-")")
        }
    }

    func refresh(owner: FileTextOwner) async throws {
        let id = switch owner {
        case let .note(id), let .inbox(id): id
        }
        state.withLock { $0.events.append("refresh \(id)") }
    }
}

final class OCRClock: Sendable {
    private let current = Mutex(Date(timeIntervalSince1970: 1_800_000_000))

    var now: Date { current.withLock { $0 } }
    func advance(by interval: TimeInterval) { current.withLock { $0 += interval } }
    /// The core's `updated_at` shape.
    func stamp() -> String { now.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true)) }
}

/// Answers `text` for every image, or fails, or waits until cancelled.
final class ScriptedRecognizer: LensTextRecognizing, @unchecked Sendable {
    enum Mode { case text(String), fail, holdFrom(call: Int) }

    let mode = Mutex(Mode.text("scanned words"))
    let calls = Mutex(0)

    func recognize(image: UIImage) async throws -> LensOCRPage {
        let call = calls.withLock { $0 += 1; return $0 }
        switch mode.withLock({ $0 }) {
        case let .text(text):
            return LensOCRPage(pageIndex: 0, lines: [], fullText: text)
        case .fail:
            throw LensOCRError.recognitionFailed
        case let .holdFrom(from):
            if call < from { return LensOCRPage(pageIndex: 0, lines: [], fullText: "page \(call)") }
            while !Task.isCancelled { try? await Task.sleep(for: .milliseconds(5)) }
            throw CancellationError()
        }
    }

    func recognize(images: [UIImage], onProgress: (@Sendable (Int, Int) -> Void)?) async throws -> LensOCRDocument {
        LensOCRDocument(pages: [])
    }

    func recognize(pdfAt url: URL, maxPages: Int?) async throws -> [LensOCRPage] { [] }
}

/// Real files on disk, named for what they hold.
enum OCRFixtures {
    static func directory() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("ocr-indexer-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    /// A PDF whose pages carry a text layer, like a Lens searchable scan.
    static func textPDF(pages: Int, in directory: URL) throws -> URL {
        try pdf(named: "text.pdf", pages: pages, in: directory) { page, _ in
            let font = UIFont.systemFont(ofSize: 18)
            ("Layer text on page \(page)" as NSString).draw(at: CGPoint(x: 40, y: 40), withAttributes: [.font: font])
        }
    }

    /// A PDF of drawn shapes only: no text layer, so every page needs Vision.
    static func rasterPDF(pages: Int, in directory: URL) throws -> URL {
        try pdf(named: "raster.pdf", pages: pages, in: directory) { _, context in
            UIColor.darkGray.setFill()
            context.fill(CGRect(x: 40, y: 40, width: 200, height: 80))
        }
    }

    static func png(in directory: URL, named name: String = "photo.png") throws -> URL {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let image = UIGraphicsImageRenderer(size: CGSize(width: 64, height: 64), format: format).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 64, height: 64))
        }
        let url = directory.appendingPathComponent(name)
        try #require(image.pngData()).write(to: url)
        return url
    }

    private static func pdf(
        named name: String, pages: Int, in directory: URL,
        draw: (Int, UIGraphicsPDFRendererContext) -> Void
    ) throws -> URL {
        let url = directory.appendingPathComponent(name)
        try UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 300, height: 200)).writePDF(to: url) { context in
            for page in 1 ... pages {
                context.beginPage()
                draw(page, context)
            }
        }
        return url
    }

    static func record(
        _ url: URL, owner: FileTextOwner, mime: String, modifiedMs: Int64 = 1_000
    ) -> IndexableAttachmentRecord {
        let attributes = try? FileManager.default.attributesOfItem(atPath: url.path)
        let size = (attributes?[.size] as? NSNumber)?.uint64Value ?? 0
        return IndexableAttachmentRecord(
            owner: owner, source: url.lastPathComponent, localPath: url.path, mimeType: mime,
            sizeBytes: size, modifiedMs: modifiedMs
        )
    }
}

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
        #expect(store.events.first == "reset photo.png")
        #expect(store.job(note, "photo.png")?.appVersion == "1.0+2")
        store.clearEvents()

        clock.advance(by: 24 * 60 * 60)
        recognizer.mode.withLock { $0 = .text("now readable") }
        await run(pass(appVersion: "1.0+2"))
        #expect(store.events == ["reset photo.png", "save photo.png 1 ocr", "refresh n1", "finish photo.png done 1"])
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

    @Test func theCoreTimestampParsesForTheRetryClock() {
        let job = FileTextJobRecord(
            owner: note, source: "a.pdf", signature: "1:1", status: .failed, pageCount: nil, error: nil,
            appVersion: "v", updatedAt: "2026-01-14T12:00:00.000Z", ocrLanguages: nil
        )
        let failedAt = Date(timeIntervalSince1970: 1_768_392_000)
        #expect(AttachmentOCRPlan.of(job, signature: "1:1", appVersion: "v", now: failedAt + 60) == .skip)
        #expect(AttachmentOCRPlan.of(job, signature: "1:1", appVersion: "v", now: failedAt + 86_400) == .start)
        #expect(AttachmentOCRPlan.of(job, signature: "2:1", appVersion: "v", now: failedAt) == .start)
    }
}

/// The device's thermal state as the pass reads it.
final class HeatFlag: Sendable {
    let state: Mutex<ProcessInfo.ThermalState>
    init(_ state: ProcessInfo.ThermalState = .nominal) { self.state = Mutex(state) }
}

/// An index owner whose reindex would be the bug this suite looks for.
struct NoReindexSearch: VaultSearching {
    func search(query: String, filter: SearchFilter?, limit: UInt32) async throws -> SearchGroups {
        SearchGroups(notes: [], journals: [], tasks: [], inbox: [])
    }
    func semanticModelLoaded() async -> Bool { false }
    func reindex() async throws { Issue.record("an attachment flush reindexed the vault") }
    func backlinks(noteId: String, order: BacklinkOrder) async throws -> [Backlink] { [] }
    func linksTo(targetId: String, order: BacklinkOrder) async throws -> [BacklinkRow] { [] }
    func unlinkedMentions(targetId: String) async throws -> [UnlinkedMention] { [] }
}
