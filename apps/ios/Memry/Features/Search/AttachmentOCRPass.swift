import Foundation
import MemryCore
import PDFKit
import UIKit

// One walk over the vault's cached PDF and image attachments, reading the text
// of each one whose bytes the index has not read yet (#5980). Mirrors desktop's
// `apps/desktop/src/main/file-text/runner.ts`:
//
// - A file's signature is `<size>:<modified ms>`. A job done under the same
//   signature is skipped without opening the file.
// - A PDF page with a text layer is read from it (`pdfText`), so a Lens
//   searchable scan costs no Vision work; a page without one is rasterized and
//   read by Vision (`ocr`).
// - Every page is saved as it finishes and a pending job reads only the pages
//   it has no part for, so a cancelled or paused pass resumes where it stopped.
// - The owner's FTS row is refreshed after pages 1, 2, 4, 8, ... and the last
//   one: page 1 of a long scan is searchable before page 2 is read.
// - Three adjacent unreadable pages fail the file. A failed job, or a done one
//   with unreadable pages, is retried a day later or under another app
//   version (desktop's `isDueForRetry`): its unreadable pages are read again
//   and the text it read stays.
//
// Runs off the main actor at the caller's priority. Logs counts and error
// codes only, never text, file names or ids.

/// What the indexer does with one attachment, given its stored job.
enum AttachmentOCRPlan: Equatable {
    case skip
    /// Same bytes, job still pending: read the pages it has no part for.
    case resume
    /// Same bytes, a failed job or a done one with unreadable pages, due:
    /// drop the unreadable parts, then read the pages it has no part for.
    case retry
    /// New or changed bytes: drop old parts first.
    case start

    static let retryAfter: TimeInterval = 24 * 60 * 60

    /// `hasUnreadableParts` is asked only for a done job that is due.
    static func of(
        _ job: FileTextJobRecord?, signature: String, appVersion: String, now: Date,
        hasUnreadableParts: @Sendable () async throws -> Bool
    ) async rethrows -> Self {
        guard let job, job.signature == signature else { return .start }
        switch job.status {
        case .pending: return .resume
        case .failed: return isDue(job, appVersion: appVersion, now: now) ? .retry : .skip
        case .done:
            guard isDue(job, appVersion: appVersion, now: now) else { return .skip }
            return try await hasUnreadableParts() ? .retry : .skip
        }
    }

    private static func isDue(_ job: FileTextJobRecord, appVersion: String, now: Date) -> Bool {
        guard job.appVersion == appVersion, let ranAt = date(job.updatedAt) else { return true }
        return now.timeIntervalSince(ranAt) >= retryAfter
    }

    /// The core writes `YYYY-MM-DDTHH:MM:SS.mmmZ`.
    private static func date(_ text: String) -> Date? {
        (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(text))
            ?? (try? Date.ISO8601FormatStyle().parse(text))
    }
}

struct AttachmentOCRPass: Sendable {
    static let maxConsecutiveFailures = 3
    /// The core's `MAX_PART_TEXT_BYTES`: it refuses a longer part, which
    /// would fail every pass at the same page.
    static let maxPartTextBytes = 4 * 1024 * 1024

    let store: any AttachmentOCRStoring
    let recognizer: any LensTextRecognizing
    let appVersion: String
    var now: @Sendable () -> Date = { Date() }
    var thermalState: @Sendable () -> ProcessInfo.ThermalState = { ProcessInfo.processInfo.thermalState }

    /// Why a pass stopped before its last attachment. Everything saved so far
    /// stays, and the next pass resumes from it.
    private enum Stop: Error { case hot }

    /// Reads every attachment that needs it. `flushed` runs on the caller's
    /// side after an owner's new text became searchable.
    func run(flushed: @escaping @Sendable () async -> Void) async {
        var read = 0
        do {
            for record in try await store.indexableAttachments() {
                try checkContinue()
                if try await index(record, flushed: flushed) { read += 1 }
            }
            Log.storage.info("attachment text pass finished", .count(read))
        } catch is CancellationError {
            Log.storage.info("attachment text pass stopped", .count(read))
        } catch Stop.hot {
            Log.storage.notice("attachment text pass paused for heat", .count(read))
        } catch {
            Log.storage.error("attachment text pass failed", .code(ErrorMapping.userFacing(error).code))
        }
    }

    private var isHot: Bool { [.serious, .critical].contains(thermalState()) }

    private func checkContinue() throws {
        try Task.checkCancellation()
        if isHot { throw Stop.hot }
    }

    /// Returns whether the attachment was read in this pass.
    private func index(
        _ record: IndexableAttachmentRecord, flushed: @escaping @Sendable () async -> Void
    ) async throws -> Bool {
        let signature = "\(record.sizeBytes):\(record.modifiedMs)"
        let job = try await store.job(owner: record.owner, source: record.source)
        var stored: Set<UInt32> = []
        let plan = try await AttachmentOCRPlan.of(
            job, signature: signature, appVersion: appVersion, now: now()
        ) { try await store.hasUnreadableParts(owner: record.owner, source: record.source) }
        switch plan {
        case .skip: return false
        case .retry:
            try await store.retry(owner: record.owner, source: record.source, appVersion: appVersion)
            fallthrough
        case .resume:
            stored = Set(try await store.storedParts(owner: record.owner, source: record.source))
        case .start:
            try await store.reset(
                owner: record.owner, source: record.source, signature: signature, appVersion: appVersion
            )
        }
        let file = File(record: record, store: store, flushed: flushed)
        if record.mimeType == "application/pdf" {
            try await readPDF(file, skipping: stored)
        } else {
            try await readImage(file)
        }
        return true
    }

    private func readPDF(_ file: File, skipping stored: Set<UInt32>) async throws {
        guard let document = PDFDocument(url: file.url), !document.isLocked else {
            Log.storage.error("an attachment pdf could not be opened", .code("ocr.index.unreadablePdf"))
            try await file.finish(.failed, pages: nil, error: "unreadable-pdf")
            return
        }
        let pageCount = UInt32(document.pageCount)
        var failuresInARow = 0
        // Pages a stopped pass saved may never have reached the FTS row.
        var unflushed = !stored.isEmpty
        for index in 0 ..< document.pageCount {
            let part = UInt32(index + 1)
            // A skipped stored page splits the run: only adjacent pages count in a row.
            if stored.contains(part) {
                failuresInARow = 0
                continue
            }
            try checkContinue()
            let (method, text) = Self.fitting(try await readPage(document.page(at: index)))
            try await file.save(part: part, method: method, text: text)
            unflushed = true
            failuresInARow = method == .unreadable ? failuresInARow + 1 : 0
            if failuresInARow >= Self.maxConsecutiveFailures {
                try await file.flush()
                Log.storage.error("an attachment pdf had unreadable pages", .code("ocr.index.pagesUnreadable"))
                try await file.finish(.failed, pages: pageCount, error: "pages-unreadable")
                return
            }
            if part & (part - 1) == 0 {
                try await file.flush()
                unflushed = false
            }
        }
        if unflushed { try await file.flush() }
        try await file.finish(.done, pages: pageCount, error: nil)
    }

    /// The text layer, else Vision over the rendered page. A page Vision
    /// fails on is `unreadable`; a cancel is not a failure and stores nothing.
    private func readPage(_ page: PDFPage?) async throws -> (ExtractedTextMethod, String) {
        guard let page else { return (.unreadable, "") }
        let layer = page.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !layer.isEmpty { return (.pdfText, layer) }
        guard let image = autoreleasepool(invoking: { VisionLensOCR.rasterizePDFPage(page) }) else {
            return (.unreadable, "")
        }
        return try await recognize(image)
    }

    private func readImage(_ file: File) async throws {
        try checkContinue()
        let data = try? Data(contentsOf: file.url, options: .mappedIfSafe)
        let (method, text) = if let data, let image = LensImageImport.downsample(data) {
            Self.fitting(try await recognize(image))
        } else {
            (ExtractedTextMethod.unreadable, "")
        }
        try await file.save(part: 1, method: method, text: text)
        if method == .unreadable {
            Log.storage.error("an attachment image could not be read", .code("ocr.index.unreadableImage"))
            try await file.finish(.failed, pages: 1, error: "unreadable-image")
            return
        }
        try await file.flush()
        try await file.finish(.done, pages: 1, error: nil)
    }

    private static func fitting(_ read: (ExtractedTextMethod, String)) -> (ExtractedTextMethod, String) {
        read.1.utf8.count > maxPartTextBytes ? (.unreadable, "") : read
    }

    private func recognize(_ image: UIImage) async throws -> (ExtractedTextMethod, String) {
        do {
            return (.ocr, try await recognizer.recognize(image: image).fullText)
        } catch {
            // Vision may answer a cancel with its own error.
            try Task.checkCancellation()
            return (.unreadable, "")
        }
    }

    /// One attachment's writes, all keyed by its owner and source.
    private struct File {
        let record: IndexableAttachmentRecord
        let store: any AttachmentOCRStoring
        let flushed: @Sendable () async -> Void

        var url: URL { URL(fileURLWithPath: record.localPath) }

        func save(part: UInt32, method: ExtractedTextMethod, text: String) async throws {
            try await store.savePart(owner: record.owner, source: record.source, part: part, method: method, text: text)
        }

        func flush() async throws {
            try await store.refresh(owner: record.owner)
            await flushed()
        }

        func finish(_ status: FileTextJobStatus, pages: UInt32?, error: String?) async throws {
            try await store.finish(
                owner: record.owner, source: record.source, status: status, pageCount: pages, error: error
            )
        }
    }
}
