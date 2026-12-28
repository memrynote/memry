import AVFoundation
import CoreGraphics
import Foundation
import MemryCore
import os
import PDFKit
import SwiftUI
import Testing
import UIKit

@testable import Memry

// Parity, lifecycle, and off-main-thread verification for:
// - `InboxPeriod.DayBoundaries` & `InboxPeriod.group`
// - `InboxStore` memoized grouping
// - `PDFThumbnailCache`
// - `InboxVideoPlayerController`
// - `InboxThumbnail.resolveFile` & `AttachmentIntegrityCache`

private func makeInboxItem(
    id: String = UUID().uuidString,
    type: String = "note",
    createdAtMs: Int64,
    archivedAtMs: Int64? = nil
) -> InboxItemRecord {
    InboxItemRecord(
        id: id, itemType: type, title: "Item \(id)", content: nil, metadataJson: nil,
        filedAtMs: nil, filedTo: nil, filedAction: nil, snoozedUntilMs: nil, snoozeReason: nil,
        archivedAtMs: archivedAtMs, viewedAtMs: nil, sourceUrl: nil, sourceTitle: nil, captureSource: nil,
        processingStatus: nil, transcription: nil, transcriptionStatus: nil,
        processingError: nil, attachmentPath: nil, thumbnailPath: nil, attachmentId: nil,
        createdAtMs: createdAtMs, modifiedAtMs: nil, tags: [], isNoteOnly: false, isBinary: false
    )
}

/// Reference implementation matching the original Foundation `Calendar` logic.
private func referencePeriod(_ ms: Int64, now: Date, calendar: Calendar) -> InboxPeriod {
    let date = Date(timeIntervalSince1970: TimeInterval(ms) / 1000)
    if calendar.isDate(date, inSameDayAs: now) { return .today }
    if let yesterday = calendar.date(byAdding: .day, value: -1, to: now),
       calendar.isDate(date, inSameDayAs: yesterday) { return .yesterday }
    return .older
}

private func referenceGroup(
    _ items: [InboxItemRecord],
    now: Date,
    calendar: Calendar,
    by time: (InboxItemRecord) -> Int64 = \.createdAtMs
) -> [(InboxPeriod, [InboxItemRecord])] {
    let buckets = Dictionary(grouping: items) { referencePeriod(time($0), now: now, calendar: calendar) }
    return InboxPeriod.allCases.compactMap { period in
        guard let rows = buckets[period], !rows.isEmpty else { return nil }
        return (period, rows)
    }
}

@Suite("Inbox period grouping parity")
struct InboxPeriodParityTests {
    @Test("matches Foundation Calendar across midnight, DST transitions, time zones, negative dates, and future timestamps")
    func parityAcrossBoundariesAndDST() throws {
        let timeZones = [
            "UTC",
            "America/Los_Angeles",
            "America/New_York",
            "America/St_Johns",   // UTC-03:30 / -02:30 DST (half-hour offset)
            "America/Santiago",   // midnight DST transitions
            "Asia/Beirut",
            "Asia/Kathmandu",     // UTC+05:45 (45-minute offset)
            "Asia/Tokyo",
            "Pacific/Kiritimati", // UTC+14
            "Pacific/Honolulu"    // UTC-10
        ]

        // Anchors covering normal day, spring-forward day + day after, fall-back day + day after, leap day, year boundary.
        let anchorISO = [
            "2026-03-08T01:30:00Z", // US spring-forward
            "2026-03-08T18:00:00Z",
            "2026-03-09T09:00:00Z", // day after spring-forward (yesterday was 23h)
            "2026-11-01T08:30:00Z", // US fall-back (25h day)
            "2026-11-02T09:00:00Z", // day after fall-back (yesterday was 25h)
            "2024-03-01T00:00:01Z", // day after leap day
            "2026-01-01T00:00:00Z", // New Year's midnight
            "1970-01-01T00:00:00Z"  // Unix epoch (yesterday is pre-1970 negative!)
        ]
        let iso = ISO8601DateFormatter()

        for tzId in timeZones {
            let tz = try #require(TimeZone(identifier: tzId))
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = tz

            for anchorStr in anchorISO {
                let now = try #require(iso.date(from: anchorStr))
                let todayStart = calendar.startOfDay(for: now)
                let tomorrowStart = try #require(calendar.date(byAdding: .day, value: 1, to: todayStart))
                let yesterdayStart = try #require(calendar.date(byAdding: .day, value: -1, to: todayStart))

                var probeMs: [Int64] = []
                for boundary in [yesterdayStart, todayStart, tomorrowStart] {
                    let baseMs = Int64(boundary.timeIntervalSince1970 * 1000)
                    probeMs.append(contentsOf: [baseMs - 3_600_000, baseMs - 1000, baseMs - 1, baseMs, baseMs + 1, baseMs + 1000, baseMs + 3_600_000])
                }
                // Multi-year + pre-1970 + far-future clock skew.
                probeMs.append(contentsOf: [
                    -86_400_000 * 365,
                    0,
                    Int64(now.addingTimeInterval(-86_400 * 400).timeIntervalSince1970 * 1000),
                    Int64(now.addingTimeInterval(86_400 * 30).timeIntervalSince1970 * 1000)
                ])

                let items = probeMs.enumerated().map { idx, ms in
                    makeInboxItem(id: "p-\(idx)", createdAtMs: ms)
                }

                for ms in probeMs {
                    let actual = InboxPeriod.of(ms, now: now, calendar: calendar)
                    let expected = referencePeriod(ms, now: now, calendar: calendar)
                    #expect(actual == expected, "mismatch for tz=\(tzId) now=\(anchorStr) ms=\(ms)")
                }

                let actualGroups = InboxPeriod.group(items, now: now, calendar: calendar)
                let expectedGroups = referenceGroup(items, now: now, calendar: calendar)
                #expect(actualGroups.map(\.0) == expectedGroups.map(\.0))
                for (a, e) in zip(actualGroups, expectedGroups) {
                    #expect(a.1.map(\.id) == e.1.map(\.id))
                }
            }
        }
    }

    @Test("empty input and 10,000-item grouping preserve exact order and section parity")
    func emptyAndTenThousandItemsParity() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "America/Los_Angeles"))
        let now = Date(timeIntervalSince1970: 1_790_251_200)

        #expect(InboxPeriod.group([], now: now, calendar: calendar).isEmpty)

        // Mix today, yesterday, older, and future items across 10,000 records.
        let nowMs = Int64(now.timeIntervalSince1970 * 1000)
        var items: [InboxItemRecord] = []
        items.reserveCapacity(10_000)
        for i in 0 ..< 10_000 {
            let offsetSeconds: Int64
            switch i % 5 {
            case 0: offsetSeconds = -Int64((i % 7200))
            case 1: offsetSeconds = -86_400 - Int64(i % 7200)
            case 2: offsetSeconds = -86_400 * Int64(2 + (i % 730))
            case 3: offsetSeconds = Int64(86_400 * 2 + (i % 3600)) // future -> .older
            default: offsetSeconds = -86_400 * Int64(i % 4)
            }
            items.append(makeInboxItem(id: "item-\(i)", createdAtMs: nowMs + offsetSeconds * 1000))
        }

        let actual = InboxPeriod.group(items, now: now, calendar: calendar)
        let expected = referenceGroup(items, now: now, calendar: calendar)
        #expect(actual.map(\.0) == expected.map(\.0))
        for (a, e) in zip(actual, expected) {
            #expect(a.1.map(\.id) == e.1.map(\.id))
        }
    }

    @MainActor
    @Test("InboxStore memoizes groupedVisibleItems and invalidates on filter, item, or day change")
    func storeMemoizationInvalidatesCorrectly() async throws {
        let vault = try InboxTestVault()
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0) ?? .gmt
        let day1 = Date(timeIntervalSince1970: 1_790_251_200) // 2026-09-24 12:00 UTC
        let day2 = day1.addingTimeInterval(86_400)            // 2026-09-25 12:00 UTC
        vault.store.clock = { day1 }

        _ = await vault.store.capture("[agent] memo note")
        _ = await vault.store.capture("https://example.com/memo-link")

        let first = vault.store.groupedVisibleItems(now: day1, calendar: calendar)
        let second = vault.store.groupedVisibleItems(now: day1, calendar: calendar)
        #expect(first.map(\.0) == second.map(\.0))
        #expect(first.flatMap { $0.1.map(\.id) } == second.flatMap { $0.1.map(\.id) })
        #expect(first.flatMap(\.1).count == 2)

        // Filtering invalidates the memoized grouping immediately.
        vault.store.toggleType("link")
        let filtered = vault.store.groupedVisibleItems(now: day1, calendar: calendar)
        #expect(filtered.flatMap { $0.1.map(\.itemType) } == ["link"])

        vault.store.typeFilter = []
        // Crossing midnight changes DayBoundaries so cached groups recompute cleanly.
        let nextDay = vault.store.groupedVisibleItems(now: day2, calendar: calendar)
        #expect(nextDay.flatMap(\.1).count == 2)
        // Captures created at wall-clock `Date()` vs `day2` may bucket into `.older`; verify exact match with uncached group.
        let expectedNextDay = InboxPeriod.group(vault.store.visibleItems, now: day2, calendar: calendar)
        #expect(nextDay.map(\.0) == expectedNextDay.map(\.0))
        #expect(nextDay.flatMap { $0.1.map(\.id) } == expectedNextDay.flatMap { $0.1.map(\.id) })
    }
}

@Suite("PDF thumbnail cache")
struct PDFThumbnailCacheTests {
    @Test("renders off MainActor, retains PDFDocument, caches hit, and invalidates on file change")
    func rendersOffMainActorCachesAndInvalidates() async throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("memry-pdf-cache-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let pdfURL = dir.appendingPathComponent("sample.pdf")
        try writeSyntheticPDF(to: pdfURL, pageCount: 3, fillColor: .systemBlue)

        let renderCount = OSAllocatedUnfairLock(initialState: 0)
        let ranOffMain = OSAllocatedUnfairLock(initialState: false)
        let cache = PDFThumbnailCache(totalCostLimit: 8 * 1024 * 1024) { url, size in
            renderCount.withLock { $0 += 1 }
            ranOffMain.withLock { $0 = !Thread.isMainThread }
            return PDFThumbnailCache.renderFirstPage(url: url, size: size)
        }

        let targetSize = CGSize(width: 300, height: 400)
        #expect(cache.cached(url: pdfURL, size: targetSize) == nil)

        let first = try #require(await cache.load(url: pdfURL, size: targetSize))
        #expect(ranOffMain.withLock { $0 })
        #expect(renderCount.withLock { $0 == 1 })
        #expect(first.size.width > 0 && first.size.height > 0)

        // Second load validates identity off MainActor and hits cache without re-rendering.
        let hit = try #require(await cache.load(url: pdfURL, size: targetSize))
        #expect(first === hit)
        #expect(cache.cached(url: pdfURL, size: targetSize) === first)
        #expect(renderCount.withLock { $0 == 1 })

        // Overwriting the PDF with different content/size: `cached` stays syscall-free
        // in memory while `load` detects the FileIdentity change off MainActor,
        // re-renders, and replaces the cache entry.
        try writeSyntheticPDF(to: pdfURL, pageCount: 5, fillColor: .systemRed)
        #expect(cache.cached(url: pdfURL, size: targetSize) === first)
        let refreshed = try #require(await cache.load(url: pdfURL, size: targetSize))
        #expect(refreshed !== first)
        #expect(cache.cached(url: pdfURL, size: targetSize) === refreshed)
        #expect(renderCount.withLock { $0 == 2 })

        // Deleting the PDF: `cached` does not hit disk synchronously, while
        // `load` detects the removal off MainActor and evicts the stale entry.
        try FileManager.default.removeItem(at: pdfURL)
        #expect(cache.cached(url: pdfURL, size: targetSize) === refreshed)
        #expect(await cache.load(url: pdfURL, size: targetSize) == nil)
        #expect(cache.cached(url: pdfURL, size: targetSize) == nil)
    }

    @Test("cancelled load returns nil without populating cache and invalid inputs return nil")
    func cancellationAndInvalidInputs() async throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("memry-pdf-cancel-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let pdfURL = dir.appendingPathComponent("cancel.pdf")
        try writeSyntheticPDF(to: pdfURL, pageCount: 1, fillColor: .systemGreen)

        let cache = PDFThumbnailCache(totalCostLimit: 4 * 1024 * 1024) { url, size in
            let image = PDFThumbnailCache.renderFirstPage(url: url, size: size)
            withUnsafeCurrentTask { $0?.cancel() }
            return image
        }

        let cancelled = await cache.load(url: pdfURL, size: CGSize(width: 300, height: 400))
        #expect(cancelled == nil)
        #expect(cache.cached(url: pdfURL, size: CGSize(width: 300, height: 400)) == nil)

        let corrupt = dir.appendingPathComponent("corrupt.pdf")
        try Data("not a pdf".utf8).write(to: corrupt)
        #expect(PDFThumbnailCache.renderFirstPage(url: corrupt, size: CGSize(width: 300, height: 400)) == nil)
        #expect(PDFThumbnailCache.renderFirstPage(url: pdfURL, size: .zero) == nil)
        #expect(PDFThumbnailCache.renderFirstPage(url: dir.appendingPathComponent("missing.pdf"), size: CGSize(width: 300, height: 400)) == nil)
    }

    private func writeSyntheticPDF(to url: URL, pageCount: Int, fillColor: UIColor) throws {
        let bounds = CGRect(x: 0, y: 0, width: 612, height: 792)
        let renderer = UIGraphicsPDFRenderer(bounds: bounds)
        try renderer.writePDF(to: url) { context in
            for page in 0 ..< pageCount {
                context.beginPage()
                fillColor.setFill()
                context.fill(CGRect(x: 40, y: 40, width: 532, height: 120))
                let text = "Page \(page + 1) of \(pageCount) synthetic benchmark text" as NSString
                text.draw(at: CGPoint(x: 40, y: 200), withAttributes: [.font: UIFont.systemFont(ofSize: 20)])
            }
        }
    }
}

@MainActor
@Suite("Inbox video player lifecycle")
struct InboxVideoPlayerLifecycleTests {
    @Test("reuses AVPlayer for same URL, stops and replaces on URL change, and pauses on disappear")
    func playerReuseReplacementAndPause() {
        var createdURLs: [URL] = []
        let controller = InboxVideoPlayerController { url in
            createdURLs.append(url)
            return AVPlayer(url: url)
        }

        let urlA = URL(fileURLWithPath: "/tmp/inbox-video-a.mp4")
        let urlB = URL(fileURLWithPath: "/tmp/inbox-video-b.mp4")

        let playerA1 = controller.bind(url: urlA)
        let playerA2 = controller.bind(url: urlA)
        #expect(playerA1 === playerA2)
        #expect(createdURLs == [urlA])
        #expect(playerA1.currentItem != nil)

        // Switching URL pauses and clears the previous player before creating the new one.
        let playerB = controller.bind(url: urlB)
        #expect(playerB !== playerA1)
        #expect(playerA1.rate == 0)
        #expect(playerA1.currentItem == nil)
        #expect(createdURLs == [urlA, urlB])
        #expect(controller.currentURL == urlB)

        // Pausing on disappear leaves player paused; teardown clears item and URL.
        controller.pause()
        #expect(playerB.rate == 0)

        controller.teardown()
        #expect(playerB.rate == 0)
        #expect(playerB.currentItem == nil)
        #expect(controller.player == nil)
        #expect(controller.currentURL == nil)
    }
}

@Suite("Off-main-thread attachment and thumbnail disk I/O")
struct OffMainDiskIOTests {
    @Test("InboxThumbnail.resolveFile prefers thumbnailPath and falls back to attachmentPath")
    func thumbnailFileResolution() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("memry-inbox-thumb-resolve-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let orig = dir.appendingPathComponent("orig.png")
        let thumb = dir.appendingPathComponent("thumb.jpg")
        try Data([1, 2, 3]).write(to: orig)

        #expect(InboxThumbnail.resolveFile(thumbnailPath: "thumb.jpg", attachmentPath: "orig.png", vaultDirectory: dir) == orig)
        try Data([4, 5, 6]).write(to: thumb)
        #expect(InboxThumbnail.resolveFile(thumbnailPath: "thumb.jpg", attachmentPath: "orig.png", vaultDirectory: dir) == thumb)
        #expect(InboxThumbnail.resolveFile(thumbnailPath: "missing.jpg", attachmentPath: "missing.png", vaultDirectory: dir) == nil)
        #expect(InboxThumbnail.resolveFile(thumbnailPath: "thumb.jpg", attachmentPath: "orig.png", vaultDirectory: nil) == nil)
    }

    @Test("AttachmentIntegrityCache verifies off MainActor, caches positive hits only, and handles torn/missing/symlink files")
    func attachmentIntegrityCacheSemantics() async throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("memry-att-integrity-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let cache = AttachmentIntegrityCache()
        let manifest = #"{"size":5}"#
        let attachment = CachedAttachment(
            attachmentId: "att-1",
            manifest: manifest,
            noteRefs: ["note-1"],
            remoteSize: 5,
            localPath: "att-1",
            downloadedAt: nil,
            unmeteredOnly: true,
            pinned: false,
            filename: "photo.png",
            mimeType: "image/png"
        )

        // Before verification, pure in-memory lookup returns nil without touching disk.
        #expect(cache.cachedIntactPath(for: attachment, baseDirectory: dir) == nil)

        // Missing file -> nil, and negative result is NOT cached.
        #expect(await cache.verifyAsync(for: attachment, baseDirectory: dir) == nil)
        #expect(cache.cachedIntactPath(for: attachment, baseDirectory: dir) == nil)

        // Torn file (3 bytes instead of 5) -> nil, not cached.
        let fileURL = dir.appendingPathComponent("att-1")
        try Data([1, 2, 3]).write(to: fileURL)
        #expect(await cache.verifyAsync(for: attachment, baseDirectory: dir) == nil)

        // Whole file (5 bytes) -> verified and cached positively.
        try Data([1, 2, 3, 4, 5]).write(to: fileURL)
        let verified = await cache.verifyAsync(for: attachment, baseDirectory: dir)
        #expect(verified == "att-1")
        #expect(cache.cachedIntactPath(for: attachment, baseDirectory: dir) == "att-1")

        // `NoteAttachmentBinding.cachedOf` hits memory directly with no pending check.
        let resolved = NoteAttachmentBinding.cachedOf("photo.png", { _ in .bound(attachment: attachment) }, cache: cache, baseDirectory: dir)
        #expect(resolved.pending == nil)
        #expect(resolved.binding == NoteAttachmentBinding.file(fileURL, "photo.png", "att-1"))

        // Symlink is rejected just like FileAttributeType.typeRegular.
        let symURL = dir.appendingPathComponent("att-sym")
        try FileManager.default.createSymbolicLink(at: symURL, withDestinationURL: fileURL)
        let symAtt = CachedAttachment(
            attachmentId: "att-sym",
            manifest: manifest,
            noteRefs: ["note-1"],
            remoteSize: 5,
            localPath: "att-sym",
            downloadedAt: nil,
            unmeteredOnly: true,
            pinned: false,
            filename: "sym.png",
            mimeType: "image/png"
        )
        #expect(cache.verifyIntactPath(for: symAtt) { dir.appendingPathComponent($0) } == nil)

        // Deleting or tearing a previously cached file causes `verifyIntactPath`
        // to evict the stale positive entry so recovery succeeds once rewritten.
        try Data([1, 2]).write(to: fileURL)
        #expect(cache.verifyIntactPath(for: attachment) { dir.appendingPathComponent($0) } == nil)
        #expect(cache.cachedIntactPath(for: attachment, baseDirectory: dir) == nil)

        try Data([1, 2, 3, 4, 5]).write(to: fileURL)
        #expect(await cache.verifyAsync(for: attachment, baseDirectory: dir) == "att-1")
        #expect(cache.cachedIntactPath(for: attachment, baseDirectory: dir) == "att-1")

        try FileManager.default.removeItem(at: fileURL)
        #expect(cache.verifyIntactPath(for: attachment) { dir.appendingPathComponent($0) } == nil)
        #expect(cache.cachedIntactPath(for: attachment, baseDirectory: dir) == nil)
    }

    @MainActor
    @Test("AttachmentRedriver posts attachmentLanded when note attachments download")
    func attachmentRedriverPostsAttachmentLandedOnDownload() async {
        final class DownloadedFiller: VaultFilling, @unchecked Sendable {
            func redriveAttachments(reachable: Reachable) async throws -> AttachmentRedriveSummary {
                AttachmentRedriveSummary(downloaded: 2, deferred: 0, failed: 0, remaining: 0)
            }
            func syncInboxAttachments(reachable: Reachable) async throws -> InboxAttachmentSyncSummary {
                InboxAttachmentSyncSummary(uploaded: 0, downloaded: 0, deferred: 0, failed: 0, released: 0)
            }
            func isFirstSyncComplete() async throws -> Bool { true }
            func firstSync(progress: @escaping @MainActor @Sendable (SyncProgress) -> Void) async throws -> FirstSyncSummary { .none }
            func pullNoteBody(noteId: String) async throws -> BodyFetchSummary {
                BodyFetchSummary(updates: 0, baselines: 0, stopped: false)
            }
        }

        let center = NotificationCenter()
        let landedCount = OSAllocatedUnfairLock(initialState: 0)
        let token = center.addObserver(forName: AttachmentOCRIndexer.attachmentLanded, object: nil, queue: nil) { _ in
            landedCount.withLock { $0 += 1 }
        }
        defer { center.removeObserver(token) }

        let redriver = AttachmentRedriver(
            filler: DownloadedFiller(),
            reachability: { .wifi },
            setting: { .wifi },
            center: center
        )
        await redriver.redrive()
        #expect(landedCount.withLock { $0 == 1 })
    }
}

extension KeyWindowSuites {
    @Suite("Note image corrupt decode recovery")
    @MainActor
    struct NoteImageCorruptRecoveryTests {
        @Test("corrupt size-matching image settles without infinite retry loop and recovers on attachmentLanded")
        func corruptSizeMatchingImageSettlesAndRecoversOnAttachmentLanded() async throws {
            let validPNG = try #require(Data(base64Encoded:
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
            ))
            let corruptBytes = Data(repeating: 0x00, count: validPNG.count)
            let dir = FileManager.default.temporaryDirectory
                .appendingPathComponent("memry-corrupt-loop-\(UUID().uuidString)", isDirectory: true)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let previousDir = AttachmentPaths.imagesDirectory
            AttachmentPaths.imagesDirectory = dir
            defer {
                AttachmentPaths.imagesDirectory = previousDir
                try? FileManager.default.removeItem(at: dir)
            }

            let filename = "corrupt-\(UUID().uuidString).png"
            let fileURL = dir.appendingPathComponent(filename)
            try corruptBytes.write(to: fileURL)

            let attachment = CachedAttachment(
                attachmentId: "att-corrupt-\(UUID().uuidString)",
                manifest: #"{"size":\#(validPNG.count)}"#,
                noteRefs: ["note-1"],
                remoteSize: Int64(validPNG.count),
                localPath: filename,
                downloadedAt: nil,
                unmeteredOnly: true,
                pinned: false,
                filename: filename,
                mimeType: "image/png"
            )
            AttachmentIntegrityCache.shared.invalidate(for: attachment, baseDirectory: dir)

            let center = NotificationCenter()
            let resolveCount = OSAllocatedUnfairLock(initialState: 0)
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
            let host = UIHostingController(
                rootView: NoteImageView(
                    url: filename,
                    name: filename,
                    caption: nil,
                    previewWidth: 200,
                    resolve: { _ in
                        resolveCount.withLock { $0 += 1 }
                        return .bound(attachment: attachment)
                    },
                    notifications: center
                )
            )
            window.rootViewController = host
            window.makeKeyAndVisible()
            defer {
                window.isHidden = true
                window.rootViewController = nil
            }

            host.view.layoutIfNeeded()
            // Wait for initial verify -> decode failure -> single integrity re-check -> settled failure
            // (4 body evaluations) to settle cleanly even under parallel test load.
            let deadline = ContinuousClock.now + .seconds(2)
            while resolveCount.withLock({ $0 }) < 4 && ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(25))
            }
            try await Task.sleep(for: .milliseconds(150))
            let countAfterSettle = resolveCount.withLock { $0 }
            #expect(countAfterSettle >= 4 && countAfterSettle <= 8, "unexpected render count before settle: \(countAfterSettle)")

            // Wait again to prove the view has settled with zero retry loop.
            try await Task.sleep(for: .milliseconds(250))
            let countAfterWait = resolveCount.withLock { $0 }
            #expect(countAfterWait == countAfterSettle, "corrupt image kept re-rendering: \(countAfterSettle) -> \(countAfterWait)")

            // Replace with valid PNG bytes (via atomic temp replace so inode/mtime change) and notify landed.
            let replacement = dir.appendingPathComponent("valid-\(UUID().uuidString).png")
            try validPNG.write(to: replacement)
            _ = try FileManager.default.replaceItemAt(fileURL, withItemAt: replacement)
            center.post(name: AttachmentOCRIndexer.attachmentLanded, object: nil)

            let maxPixels = LocalImage.targetPixelSize(maxWidth: 200, displayScale: window.screen.scale)
            let recoverDeadline = ContinuousClock.now + .seconds(2)
            while ImageThumbnailCache.shared.cached(url: fileURL, maxPixelSize: maxPixels) == nil && ContinuousClock.now < recoverDeadline {
                try await Task.sleep(for: .milliseconds(25))
            }
            let countAfterLanded = resolveCount.withLock { $0 }
            #expect(countAfterLanded > countAfterWait, "attachmentLanded did not trigger recovery")
            #expect(
                ImageThumbnailCache.shared.cached(url: fileURL, maxPixelSize: maxPixels) != nil,
                "recovered valid PNG should decode and populate ImageThumbnailCache"
            )
        }
    }
}
