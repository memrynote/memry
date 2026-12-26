import CryptoKit
import Foundation
import MemryCore
import os
import SQLite3
import Testing

@testable import Memry

// IB030 / IB032 / IB09: the inbox store over a real scratch vault, and the
// formatting every row and menu shows.

@MainActor
struct InboxTestVault {
    let vault: Vault
    let inbox: Inbox
    let store: InboxStore
    let directory: URL

    init(knownLinksPublisher: KnownLinksPublisher = KnownLinksPublisher()) throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("memry-inbox-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        vault = try Vault.open(vaultId: "vault-inbox-test", directory: directory.path)
        inbox = try vault.inbox(store: TaskTestKeychain())
        store = InboxStore(
            core: inbox, vaultId: "vault-inbox-test", vaultDirectory: directory, filler: nil,
            transcription: .scripted, knownLinksPublisher: knownLinksPublisher
        )
    }
}

extension InboxTranscription {
    /// Never reaches `SFSpeechRecognizer`: its permission prompt goes
    /// unanswered in a test host and the awaiting test hangs (#2834).
    static let scripted = InboxTranscription(transcribe: { _ in .transcribed("[agent] transcript") })
}

private func record(
    type: String = "note",
    title: String = "[agent] thing",
    created: Date,
    metadata: String? = nil,
    sourceUrl: String? = nil,
    transcription: String? = nil,
    transcriptionStatus: String? = nil
) -> InboxItemRecord {
    InboxItemRecord(
        id: UUID().uuidString, itemType: type, title: title, content: nil, metadataJson: metadata,
        filedAtMs: nil, filedTo: nil, filedAction: nil, snoozedUntilMs: nil, snoozeReason: nil,
        archivedAtMs: nil, viewedAtMs: nil, sourceUrl: sourceUrl, sourceTitle: nil, captureSource: nil,
        processingStatus: nil, transcription: transcription, transcriptionStatus: transcriptionStatus,
        processingError: nil, attachmentPath: nil, thumbnailPath: nil, attachmentId: nil, createdAtMs: Int64(created.timeIntervalSince1970 * 1000),
        modifiedAtMs: nil, tags: [], isNoteOnly: false, isBinary: false
    )
}

@Suite("Inbox formatting")
struct InboxFormattingTests {
    let now = Date(timeIntervalSince1970: 1_790_251_200) // 2026-09-24 12:00 UTC

    @Test func ages_follow_format_compact_relative_time() {
        #expect(InboxMeta.age(now.addingTimeInterval(-20), now: now) == "now")
        #expect(InboxMeta.age(now.addingTimeInterval(-12 * 60), now: now) == "12m")
        #expect(InboxMeta.age(now.addingTimeInterval(-3 * 3600), now: now) == "3h")
        #expect(InboxMeta.age(now.addingTimeInterval(-9 * 86_400), now: now) == "9d")
        #expect(InboxMeta.duration(42) == "0:42")
        #expect(InboxMeta.duration(125.9) == "2:05")
    }

    @Test func a_link_row_says_domain_then_age() {
        let row = InboxRowText.make(record(type: "link", created: now.addingTimeInterval(-600),
                                           sourceUrl: "https://www.linear.app/blog"), now: now)
        #expect(row.meta.map(\.text) == ["linear.app", "10m"])
        #expect(row.preview == nil)
    }

    @Test func a_voice_row_adds_its_transcript_and_amber_duration() {
        let row = InboxRowText.make(record(type: "voice", created: now.addingTimeInterval(-3600),
                                           metadata: #"{"duration":42}"#, transcription: "Pick up the cable"), now: now)
        #expect(row.preview == "“Pick up the cable”")
        #expect(row.meta.first == InboxMetaPart(text: "0:42", accented: true))
        let pending = InboxRowText.make(record(type: "voice", created: now, transcriptionStatus: "pending"), now: now)
        #expect(pending.preview == InboxCopy.transcribing)
    }

    @Test func pdf_pages_reminder_kind_and_stale_age() {
        let pdf = InboxRowText.make(record(type: "pdf", created: now.addingTimeInterval(-86_400),
                                           metadata: #"{"pageCount":12}"#), now: now)
        #expect(pdf.meta.map(\.text) == ["12 pages", "1d"])
        let reminder = InboxRowText.make(record(type: "reminder", title: "x", created: now.addingTimeInterval(-3 * 86_400),
                                                metadata: #"{"targetType":"task","targetTitle":"Decide on pricing"}"#), now: now)
        #expect(reminder.title == "Decide on pricing")
        #expect(reminder.meta.first == InboxMetaPart(text: "Reminder · Task", accented: true))
        let stale = InboxRowText.make(record(created: now.addingTimeInterval(-9 * 86_400)), now: now)
        #expect(stale.meta.last == InboxMetaPart(text: "9d", accented: true))
    }

    /// Desktop's `canFileItem`: embedding an image needs a linked note.
    @Test func filing_confirms_only_when_it_can_land() {
        #expect(!InboxFileSheet.canConfirm(isImage: true, mode: .embed, linkCount: 0, hasFolder: true))
        #expect(InboxFileSheet.canConfirm(isImage: true, mode: .embed, linkCount: 1, hasFolder: false))
        #expect(InboxFileSheet.canConfirm(isImage: true, mode: .link, linkCount: 0, hasFolder: true))
        #expect(InboxFileSheet.canConfirm(isImage: false, mode: .embed, linkCount: 0, hasFolder: true))
        #expect(!InboxFileSheet.canConfirm(isImage: false, mode: .embed, linkCount: 0, hasFolder: false))
    }

    @Test func a_social_link_names_its_platform() {
        #expect(InboxCopy.viewOn(platform: "twitter") == "View on X")
        #expect(InboxCopy.viewOn(platform: "reddit") == "View on Reddit")
        #expect(InboxCopy.viewOn(platform: "Instagram") == "View on Instagram")
        #expect(InboxCopy.viewOn(platform: "somewhere") == InboxCopy.openPost)
        #expect(InboxCopy.viewOn(platform: nil) == InboxCopy.openPost)
    }

    @Test func rows_group_by_local_day() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0) ?? .gmt
        let ms = { (date: Date) in Int64(date.timeIntervalSince1970 * 1000) }
        #expect(InboxPeriod.of(ms(now.addingTimeInterval(-3600)), now: now, calendar: calendar) == .today)
        #expect(InboxPeriod.of(ms(now.addingTimeInterval(-86_400)), now: now, calendar: calendar) == .yesterday)
        #expect(InboxPeriod.of(ms(now.addingTimeInterval(-3 * 86_400)), now: now, calendar: calendar) == .older)
    }

    @Test func snooze_presets_match_desktop() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0) ?? .gmt
        // Thursday 12:00: later today = max(15:00, 18:00) = 18:00.
        let later = InboxSnoozePreset.laterToday.date(now: now, calendar: calendar)
        #expect(calendar.component(.hour, from: later) == 18)
        // 16:00 -> 19:00 (three hours beats 18:00).
        let four = now.addingTimeInterval(4 * 3600)
        #expect(calendar.component(.hour, from: InboxSnoozePreset.laterToday.date(now: four, calendar: calendar)) == 19)
        // 19:00 -> 09:00 tomorrow.
        let seven = now.addingTimeInterval(7 * 3600)
        let next = InboxSnoozePreset.laterToday.date(now: seven, calendar: calendar)
        #expect(calendar.component(.hour, from: next) == 9)
        #expect(calendar.component(.day, from: next) == 25)
        #expect(calendar.component(.weekday, from: InboxSnoozePreset.thisWeekend.date(now: now, calendar: calendar)) == 7)
        #expect(calendar.component(.weekday, from: InboxSnoozePreset.nextWeek.date(now: now, calendar: calendar)) == 2)
        #expect(InboxSnoozePreset.inOneHour.date(now: now, calendar: calendar) == now.addingTimeInterval(3600))
    }

    @Test func the_review_nudge_fires_at_its_next_time() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0) ?? .gmt
        let today = InboxNotifications.nextFire("18:00", now: now, calendar: calendar)
        #expect(today.map { calendar.component(.day, from: $0) } == 24)
        let tomorrow = InboxNotifications.nextFire("09:00", now: now, calendar: calendar)
        #expect(tomorrow.map { calendar.component(.day, from: $0) } == 25)
    }

    @Test func a_page_head_gives_the_fields_desktop_stores() throws {
        let html = """
        <html><head><title>Fallback &amp; title</title>
        <meta name="description" content="plain">
        <meta property='og:description' content="Small teams &amp; short cycles">
        <meta content="/hero.png" property="og:image">
        <meta property="og:site_name" content="Linear">
        <link rel="shortcut icon" href="/favicon.ico"></head></html>
        """
        let base = try #require(URL(string: "https://linear.app/method"))
        let page = InboxLinkPage.parse(html, base: base)
        #expect(page.title == "Fallback & title")
        #expect(page.description == "Small teams & short cycles")
        #expect(page.heroImage == "https://linear.app/hero.png")
        #expect(page.siteName == "Linear")
        #expect(page.favicon == "https://linear.app/favicon.ico")
        #expect(InboxLinkPage.parse("<p>no head</p>", base: base) == InboxLinkPage())
    }

    /// The bundled Defuddle script runs in this app's JavaScriptCore: the
    /// shims it needs are there and relative addresses resolve.
    @Test func a_page_gives_its_article_as_markdown() async throws {
        let paragraph = "<p>Small teams ship in short cycles and write down what they learn as they go.</p>"
        let html = """
        <html><head><title>How we build</title><meta name="author" content="Kaan"></head><body>
        <nav><a href="/">Home</a></nav>
        <article><h1>How we build</h1><h2>Cycles</h2>
        \(String(repeating: paragraph, count: 12))
        <p><img src="/chart.png" alt="Chart"></p></article></body></html>
        """
        let url = try #require(URL(string: "https://linear.app/method"))
        let article = try #require(await InboxArticle.extract(html: html, url: url))
        #expect(article.markdown.contains("## Cycles"))
        #expect(article.markdown.contains("https://linear.app/chart.png"))
        #expect(!article.markdown.contains("Home"))
        let metadata = try #require(
            try JSONSerialization.jsonObject(with: Data(article.metadataJson.utf8)) as? [String: Any]
        )
        #expect(metadata["extractionStatus"] as? String == "full")
        #expect((metadata["properties"] as? [String: Any])?["source"] as? String == url.absoluteString)
        #expect(await InboxArticle.extract(html: "<html><body></body></html>", url: url) == nil)
    }
}

@MainActor
@Suite("Inbox store", .serialized)
struct InboxStoreTests {
    @Test func capture_lists_and_archive_hides_with_undo() async throws {
        let vault = try InboxTestVault()
        let result = await vault.store.capture("[agent] a thought worth keeping")
        guard case let .captured(id) = result else {
            Issue.record("expected a capture, got \(result)")
            return
        }
        #expect(vault.store.items.map(\.id) == [id])
        #expect(vault.store.toast?.message == InboxCopy.itemCaptured)
        let duplicate = await vault.store.capture("[agent] a thought worth keeping")
        if case .duplicate = duplicate {} else { Issue.record("expected the duplicate notice") }
        guard let item = vault.store.items.first else { return }
        await vault.store.archive(item)
        #expect(vault.store.items.isEmpty)
        #expect(vault.store.toast?.undo != nil)
        await vault.store.toast?.undo?()
        #expect(vault.store.items.map(\.id) == [id])
    }

    /// The sidebar's Inbox badge is desktop's count (`app-sidebar.tsx`
    /// `inboxCount`): a reminder stops counting once viewed, a capture counts
    /// until it leaves. Reminders arrive from desktop, so the test turns two
    /// captures into reminders in the vault's tables.
    @Test func the_badge_skips_viewed_reminders_like_desktop() async throws {
        let scratch = try InboxTestVault()
        for text in ["[agent] keep this one", "[agent] remind me first", "[agent] remind me second"] {
            _ = await scratch.store.capture(text)
        }
        #expect(scratch.store.badgeCount == 3)
        let database = scratch.directory.appendingPathComponent(VaultFiles.dataDatabaseName).path
        try execute("""
            UPDATE sync_items SET payload = json_set(payload, '$.type', 'reminder')
             WHERE item_type = 'inbox' AND item_id IN (SELECT id FROM inbox_items WHERE title LIKE '[agent] remind%');
            UPDATE inbox_items SET type = 'reminder' WHERE title LIKE '[agent] remind%';
            """, in: database)
        await scratch.store.refresh()
        guard let viewed = scratch.store.items.first(where: { $0.itemType == "reminder" }) else {
            Issue.record("expected the reminders")
            return
        }
        await scratch.store.markViewed(viewed.id)
        #expect(scratch.store.badgeCount == 2)
    }

    @Test func the_type_filter_and_the_views() async throws {
        let vault = try InboxTestVault()
        _ = await vault.store.capture("[agent] one note here to keep")
        _ = await vault.store.capture("https://example.com/agent/1")
        #expect(vault.store.count(of: "link") == 1)
        vault.store.toggleType("link")
        #expect(vault.store.visibleItems.map(\.itemType) == ["link"])
        vault.store.typeFilter = []
        guard let note = vault.store.items.first(where: { $0.itemType == "note" }) else { return }
        await vault.store.snooze([note.id], until: Date().addingTimeInterval(3600))
        #expect(vault.store.items.count == 1)
        await vault.store.select(.snoozed)
        #expect(vault.store.panel?.upcoming.count == 1)
        await vault.store.file(note, to: "Agent Test", tags: [])
        await vault.store.select(.insights)
        #expect(vault.store.history.count == 1)
    }

    /// IB22: what the Share extension left is captured on load through the
    /// composer's path (`quick-capture`), the queue empties, a duplicate link
    /// is skipped unless "Capture anyway" was chosen, and the extension's
    /// digests follow the inbox.
    @Test func shared_drops_are_captured_on_load() async throws {
        let vault = try InboxTestVault()
        let root = vault.directory.appendingPathComponent("group", isDirectory: true)
        vault.store.shareRoot = root
        let link = "https://example.com/agent/share"
        func drop(_ kind: ShareDrop.Kind, _ text: String?, force: Bool = false, at seconds: Double) -> ShareDrop {
            ShareDrop(id: UUID().uuidString, kind: kind, text: text, force: force,
                      createdAt: Date(timeIntervalSince1970: seconds))
        }
        try ShareQueue.enqueue(drop(.link, link, at: 1), payload: nil, root: root)
        try ShareQueue.enqueue(drop(.text, "[agent] a thought shared from Safari", at: 2), payload: nil, root: root)
        let png = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).png")
        try Data(base64Encoded: Self.onePixelPNG)?.write(to: png)
        var file = drop(.file, nil, at: 3)
        file.filename = "[agent] shared.png"
        file.mimeType = "image/png"
        try ShareQueue.enqueue(file, payload: png, root: root)
        try ShareQueue.enqueue(drop(.link, link, at: 4), payload: nil, root: root)

        await vault.store.load()
        #expect(Set(vault.store.items.map(\.itemType)) == ["link", "note", "image"])
        #expect(vault.store.items.allSatisfy { $0.captureSource == "quick-capture" })
        #expect(ShareQueue.pending(root: root).isEmpty)
        #expect(ShareQueue.isKnown(link, root: root))
        #expect(!ShareQueue.isKnown("https://example.com/agent/other", root: root))

        try ShareQueue.enqueue(drop(.link, link, force: true, at: 5), payload: nil, root: root)
        await vault.store.load()
        #expect(vault.store.items.filter { $0.sourceUrl == link }.count == 2)
    }

    /// Differential check: fast hex digest and JSON serialization produce
    /// byte-for-byte identical output to the reference `String(format:)` +
    /// `JSONEncoder` implementation across ASCII, Unicode, duplicates, and empty input.
    @Test func known_links_file_is_byte_identical_to_reference_sha256_json() throws {
        func referenceDigest(_ text: String) -> String {
            SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
        }
        func referenceBytes(_ addresses: [String]) throws -> Data {
            let digests = Array(Set(addresses.map(referenceDigest))).sorted()
            return try JSONEncoder().encode(digests)
        }

        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("memry-known-links-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }

        let cases: [[String]] = [
            [],
            [""],
            ["https://example.com/only-one"],
            [
                "https://example.com/dup",
                "https://example.com/dup",
                "https://example.com/path?a=1&b=2#frag",
                "https://example.com/unicode/café/日本語/🚀",
                "https://memrynote.com/notes/🚀?q=hello%20world"
            ],
            (0..<200).map { "https://example.com/item/\($0 % 150)?k=\(($0 * 2654435761) & 0xFFFF)" }
        ]

        for addresses in cases {
            for url in addresses {
                #expect(ShareQueue.digest(url) == referenceDigest(url))
            }
            ShareQueue.publishKnownLinks(addresses, root: root)
            let actual = try Data(contentsOf: ShareQueue.knownLinksFile(root: root))
            let expected = try referenceBytes(addresses)
            #expect(actual == expected)
            for url in addresses {
                #expect(ShareQueue.isKnown(url, root: root))
            }
            #expect(!ShareQueue.isKnown("https://example.com/never-captured-\(addresses.count)", root: root))
        }
    }

    /// Regression test: unchanged refreshes and non-link captures do not
    /// re-hash or rewrite `inbox-known-links.json`, and stale generations
    /// cannot overwrite newer state.
    @Test func known_links_publisher_deduplicates_and_orders_generations() async throws {
        let vault = try InboxTestVault()
        let root = vault.directory.appendingPathComponent("group-dedup", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        vault.store.shareRoot = root

        await vault.store.refresh()
        #expect(await vault.store.knownLinksPublisher.writeCount == 1)

        // Second refresh with identical empty link set skips rewriting.
        await vault.store.refresh()
        #expect(await vault.store.knownLinksPublisher.writeCount == 1)

        // Non-link capture leaves the link set unchanged -> still 1 write.
        _ = await vault.store.capture("[agent] plain note without link")
        #expect(await vault.store.knownLinksPublisher.writeCount == 1)

        // New link capture updates the file -> writeCount advances to 2.
        let link = "https://example.com/agent/new-link"
        _ = await vault.store.capture(link)
        #expect(await vault.store.knownLinksPublisher.writeCount == 2)
        #expect(ShareQueue.isKnown(link, root: root))

        // Out-of-order older generation is ignored.
        await vault.store.knownLinksPublisher.publish(items: [], root: root, generation: 1)
        #expect(await vault.store.knownLinksPublisher.writeCount == 2)
        #expect(ShareQueue.isKnown(link, root: root))
    }

    /// Regression test: switching vaults shares one `KnownLinksPublisher` and
    /// monotonic generation counter so an in-flight publish from the previous
    /// vault cannot overwrite the new vault's digests or desync the dedup cache.
    @Test func vault_switch_serializes_known_links_and_blocks_stale_vault_writes() async throws {
        let sharedPublisher = KnownLinksPublisher()
        let vaultA = try InboxTestVault(knownLinksPublisher: sharedPublisher)
        let vaultB = try InboxTestVault(knownLinksPublisher: sharedPublisher)
        let sharedRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("memry-vault-switch-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: sharedRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: sharedRoot) }

        vaultA.store.shareRoot = sharedRoot
        vaultB.store.shareRoot = sharedRoot

        let linkA = "https://example.com/vault-a/only"
        let linkB = "https://example.com/vault-b/only"
        _ = await vaultA.store.capture(linkA)
        #expect(ShareQueue.isKnown(linkA, root: sharedRoot))
        #expect(!ShareQueue.isKnown(linkB, root: sharedRoot))

        // Capture a stale snapshot and generation from Vault A before switching to Vault B.
        let staleItemsA = vaultA.store.items
        let staleGenA = KnownLinksPublisher.nextGeneration()

        // Switch to Vault B: its capture gets a newer generation and writes Vault B's link.
        _ = await vaultB.store.capture(linkB)
        let writesAfterB = await sharedPublisher.writeCount
        #expect(ShareQueue.isKnown(linkB, root: sharedRoot))
        #expect(!ShareQueue.isKnown(linkA, root: sharedRoot))

        // Late-arriving write from Vault A with its older generation must be dropped.
        await sharedPublisher.publish(items: staleItemsA, root: sharedRoot, generation: staleGenA)
        #expect(await sharedPublisher.writeCount == writesAfterB)
        #expect(ShareQueue.isKnown(linkB, root: sharedRoot))
        #expect(!ShareQueue.isKnown(linkA, root: sharedRoot))

        // Subsequent unchanged refresh on Vault B stays deduplicated and coherent with disk.
        await vaultB.store.refresh()
        #expect(await sharedPublisher.writeCount == writesAfterB)
        #expect(ShareQueue.isKnown(linkB, root: sharedRoot))
    }

    /// Regression test: a transient write failure while an older file exists
    /// does not poison `lastPublished`, so a subsequent retry with the same
    /// link set still writes to disk and succeeds.
    @Test func failed_known_links_write_does_not_poison_cache_and_retries() async throws {
        let publisher = KnownLinksPublisher()
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("memry-failed-write-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: root.path)
            try? FileManager.default.removeItem(at: root)
        }

        let oldLink = "https://example.com/old-persisted"
        let newLink = "https://example.com/new-pending"
        let oldItems = [record(type: "link", created: Date(), sourceUrl: oldLink)]
        let newItems = [record(type: "link", created: Date(), sourceUrl: newLink)]

        // Seed an older valid file on disk.
        await publisher.publish(items: oldItems, root: root, generation: KnownLinksPublisher.nextGeneration())
        #expect(await publisher.writeCount == 1)
        #expect(ShareQueue.isKnown(oldLink, root: root))

        // Make the directory read-only so atomic temp-file creation fails while the old file remains.
        try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: root.path)
        let directOk = ShareQueue.publishKnownLinks(uniqueAddresses: [newLink], root: root)
        #expect(!directOk)

        await publisher.publish(items: newItems, root: root, generation: KnownLinksPublisher.nextGeneration())
        #expect(await publisher.writeCount == 1)
        #expect(ShareQueue.isKnown(oldLink, root: root))
        #expect(!ShareQueue.isKnown(newLink, root: root))

        // Restore write permissions and retry the exact same `newItems`: must not be skipped.
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: root.path)
        await publisher.publish(items: newItems, root: root, generation: KnownLinksPublisher.nextGeneration())
        #expect(await publisher.writeCount == 2)
        #expect(ShareQueue.isKnown(newLink, root: root))
        #expect(!ShareQueue.isKnown(oldLink, root: root))
    }

    private static let onePixelPNG =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

    /// A memo left "pending" by a process that ended mid-transcription is
    /// picked up again: its audio is on this phone. One captured elsewhere
    /// (no local file) stays as it is.
    @Test func a_stranded_transcription_is_resumed() async throws {
        let vault = try InboxTestVault()
        let relative = "attachments/inbox/[agent]-memo/voice-memo.m4a"
        let file = vault.directory.appendingPathComponent(relative)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data([0, 1, 2]).write(to: file)
        let here = try vault.inbox.captureVoice(
            id: "[agent]-memo", durationSeconds: 3, format: "m4a", size: 3, attachmentPath: relative,
            waveform: [], transcriptionStatus: "pending", captureSource: "inline"
        )
        let elsewhere = try vault.inbox.captureVoice(
            id: "[agent]-remote", durationSeconds: 3, format: "m4a", size: 3,
            attachmentPath: "attachments/inbox/[agent]-remote/voice-memo.m4a",
            waveform: [], transcriptionStatus: "pending", captureSource: "inline"
        )
        await vault.store.refresh()
        await vault.store.resumeTranscriptions()
        #expect(vault.store.item(here.id)?.transcriptionStatus == "complete")
        #expect(vault.store.item(here.id)?.transcription == "[agent] transcript")
        #expect(vault.store.item(elsewhere.id)?.transcriptionStatus == "pending")
    }

    @Test func a_failed_voice_transcription_records_reason_and_retry_clears_it() async throws {
        let scratch = try InboxTestVault()
        let attempts = OSAllocatedUnfairLock(initialState: 0)
        let store = InboxStore(
            core: scratch.inbox, vaultId: "vault-inbox-test", vaultDirectory: scratch.directory, filler: nil,
            transcription: InboxTranscription { _ in
                let call = attempts.withLock { count -> Int in
                    count += 1
                    return count
                }
                return call == 1 ? .failed(.onDeviceUnavailable) : .transcribed("[agent] hola mundo")
            }
        )
        let tempAudio = FileManager.default.temporaryDirectory.appendingPathComponent("voice-\(UUID().uuidString).m4a")
        try Data([0, 1, 2, 3]).write(to: tempAudio)
        let captured = await store.captureVoice(file: tempAudio, duration: 2.5, waveform: [0.3, 0.7], transcribe: true)
        guard case let .captured(id) = captured else {
            Issue.record("expected a voice capture, got \(captured)")
            return
        }
        #expect(store.item(id)?.transcriptionStatus == "failed")
        #expect(store.transcriptionFailures[id] == .onDeviceUnavailable)
        #expect(InboxCopy.transcriptionFailureMessage(store.transcriptionFailures[id]) == InboxCopy.transcriptionOnDeviceUnavailable)

        await store.transcribeVoice(id)
        #expect(store.item(id)?.transcriptionStatus == "complete")
        #expect(store.item(id)?.transcription == "[agent] hola mundo")
        #expect(store.transcriptionFailures[id] == nil)
    }

    /// Desktop's limits: a type outside the allow-list and a file over 50 MB
    /// are refused with their own message, and nothing is captured.
    @Test func an_unsupported_or_oversized_file_is_refused() async throws {
        let vault = try InboxTestVault()
        let odd = await vault.store.captureFile(data: Data([1, 2, 3]), filename: "[agent] x.exe", mimeType: "application/x-msdownload")
        if case .failed = odd {} else { Issue.record("expected a refusal, got \(odd)") }
        #expect(vault.store.failure?.code == InboxErrors.unsupportedType.code)
        let big = await vault.store.captureFile(
            data: Data(count: 50 * 1024 * 1024 + 1), filename: "[agent] big.pdf", mimeType: "application/pdf"
        )
        if case .failed = big {} else { Issue.record("expected a refusal, got \(big)") }
        #expect(vault.store.failure?.code == InboxErrors.tooLarge.code)
        #expect(vault.store.items.isEmpty)
    }

    /// A photo whose upload fails stays in the inbox and leaves no empty note
    /// behind: each retry used to add one more "[agent] photo" twin.
    @Test func a_failed_file_upload_leaves_no_empty_note() async throws {
        let scratch = try InboxTestVault()
        let notes = scratch.vault.notes()
        let store = InboxStore(
            core: scratch.inbox, vaultId: "vault-inbox-test", vaultDirectory: scratch.directory,
            filler: UploadRefused(), notes: notes,
            writer: try scratch.vault.notesWriter(store: TaskTestKeychain()),
            transcription: .scripted
        )
        let bytes = Data([0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10])
        let result = await store.captureFile(data: bytes, filename: "[agent] photo.jpg", mimeType: "image/jpeg")
        guard case .captured = result, let item = store.items.first else {
            Issue.record("expected a capture, got \(result)")
            return
        }
        await store.file(item, to: "Agent Test", tags: [])
        #expect(store.items.map(\.id) == [item.id])
        #expect(try notes.list().isEmpty)
    }
}

/// IB01a: a read that fails puts the failure row over the list, and Try
/// again (`load`) clears it once the reads answer. The table is renamed away
/// under the store and back, the nearest a test gets to a read failing live.
@MainActor
@Suite("Inbox failure row", .serialized)
struct InboxFailureTests {
    @Test func a_failed_read_shows_the_row_and_try_again_clears_it() async throws {
        let scratch = try InboxTestVault()
        let database = scratch.directory.appendingPathComponent(VaultFiles.dataDatabaseName).path
        try execute("ALTER TABLE inbox_items RENAME TO inbox_items_away", in: database)
        await scratch.store.load()
        #expect(scratch.store.failure != nil)
        try execute("ALTER TABLE inbox_items_away RENAME TO inbox_items", in: database)
        await scratch.store.load()
        #expect(scratch.store.failure == nil)
    }
}

func execute(_ sql: String, in path: String) throws {
    var handle: OpaquePointer?
    guard sqlite3_open(path, &handle) == SQLITE_OK else { throw CocoaError(.fileReadUnknown) }
    defer { sqlite3_close(handle) }
    guard sqlite3_exec(handle, sql, nil, nil, nil) == SQLITE_OK else { throw CocoaError(.fileWriteUnknown) }
}

/// A filler whose upload refuses (the shared default), nothing else scripted.
private final class UploadRefused: VaultFilling, @unchecked Sendable {
    func isFirstSyncComplete() async throws -> Bool { true }
    func firstSync(
        progress: @escaping @MainActor @Sendable (SyncProgress) -> Void
    ) async throws -> FirstSyncSummary { .none }
    func pullNoteBody(noteId: String) async throws -> BodyFetchSummary {
        BodyFetchSummary(updates: 0, baselines: 0, stopped: false)
    }
}

@MainActor
@Suite("Inbox file destinations")
struct InboxFileDestinationTests {
    /// #2920: a folder that exists only because a note lives in it (no
    /// `folder_config` row) is offered by the File sheet, as the notes tree shows it.
    @Test func the_file_sheet_offers_folders_derived_from_note_paths() async throws {
        let scratch = try InboxTestVault()
        let writer = try scratch.vault.notesWriter(store: TaskTestKeychain())
        _ = try writer.create(title: "[agent] nested", folderPath: "Projects/Alpha")
        let store = InboxStore(
            core: scratch.inbox, vaultId: "vault-inbox-test", vaultDirectory: scratch.directory,
            filler: nil, notes: scratch.vault.notes(), writer: writer, transcription: .scripted
        )
        let paths = await store.fileDestinations().map(\.path)
        #expect(paths.contains("Projects"))
        #expect(paths.contains("Projects/Alpha"))
    }
}
