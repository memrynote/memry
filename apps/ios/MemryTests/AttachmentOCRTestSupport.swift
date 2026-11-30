import Foundation
import MemryCore
import PDFKit
import Synchronization
import Testing
import UIKit

@testable import Memry

// Fakes and fixtures for the #5980 attachment text indexer suite.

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

    func hasUnreadableParts(owner: FileTextOwner, source: String) async throws -> Bool {
        state.withLock { $0.events.append("has unreadable \(source)") }
        return parts(owner, source).values.contains(.unreadable)
    }

    func retry(owner: FileTextOwner, source: String, appVersion: String) async throws {
        let stamp = clock.stamp()
        state.withLock {
            let key = Self.key(owner, source)
            $0.parts[key] = $0.parts[key]?.filter { $0.value != .unreadable }
            $0.jobs[key]?.status = .pending
            $0.jobs[key]?.error = nil
            $0.jobs[key]?.appVersion = appVersion
            $0.jobs[key]?.updatedAt = stamp
            $0.events.append("retry \(source)")
        }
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

/// Answers `text` for every image, or fails (on every call or on the given
/// 1-based calls), or waits until cancelled.
final class ScriptedRecognizer: LensTextRecognizing, @unchecked Sendable {
    enum Mode { case text(String), fail, failOn(calls: Set<Int>), holdFrom(call: Int) }

    let mode = Mutex(Mode.text("scanned words"))
    let calls = Mutex(0)

    func recognize(image: UIImage) async throws -> LensOCRPage {
        let call = calls.withLock { $0 += 1; return $0 }
        switch mode.withLock({ $0 }) {
        case let .text(text):
            return LensOCRPage(pageIndex: 0, lines: [], fullText: text)
        case .fail:
            throw LensOCRError.recognitionFailed
        case let .failOn(calls):
            if calls.contains(call) { throw LensOCRError.recognitionFailed }
            return LensOCRPage(pageIndex: 0, lines: [], fullText: "page \(call)")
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
