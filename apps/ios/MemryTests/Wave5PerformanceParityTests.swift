import Foundation
import MemryCore
import SwiftUI
import Synchronization
import Testing
import UIKit

@testable import Memry

// Wave-5 10WH parity, invalidation, and adverse-condition regression tests:
// 1. VaultLinkIndex / VaultLinkIndexStore (shared immutable index, single-flight
//    coalescing, mutation/sync invalidation, cross-vault isolation).
// 2. CodeHighlighter (exact token & attribute parity across all language
//    families, Unicode/emoji/CRLF/trailing backslash, Light/Dark scheme
//    isolation, bounded cache + VaultMediaCaches.clearAll).
// 3. JournalStore active-window refresh, stale eviction, revisit reload, and
//    deduplicated loadMonthIfNeeded / loadYearIfNeeded.
// 4. EmojiCatalog thread-safe cache & bundle isolation.

// MARK: - Helpers

private struct TransientReadFailure: Error {}

private final class CountingVaultReader: NotesReading, @unchecked Sendable {
    private struct State {
        var notes: [NoteSummary]
        var tags: [TagSummary]
        var listCalls = 0
        var tagsCalls = 0
        var delayNs: UInt64
        var failList = false
        var failTags = false
    }

    private let state: Mutex<State>

    init(notes: [NoteSummary], tags: [TagSummary], delayNs: UInt64 = 0, failList: Bool = false, failTags: Bool = false) {
        self.state = Mutex(State(notes: notes, tags: tags, delayNs: delayNs, failList: failList, failTags: failTags))
    }

    var listCalls: Int { state.withLock { $0.listCalls } }
    var tagsCalls: Int { state.withLock { $0.tagsCalls } }

    func update(notes: [NoteSummary], tags: [TagSummary], failList: Bool = false, failTags: Bool = false) {
        state.withLock {
            $0.notes = notes
            $0.tags = tags
            $0.failList = failList
            $0.failTags = failTags
        }
    }

    func folders() async throws -> [FolderSummary] { [] }

    func list() async throws -> [NoteSummary] {
        let (delay, shouldFail) = state.withLock { s -> (UInt64, Bool) in
            s.listCalls += 1
            return (s.delayNs, s.failList)
        }
        if delay > 0 { try await Task.sleep(nanoseconds: delay) }
        if shouldFail { throw TransientReadFailure() }
        return state.withLock { $0.notes }
    }

    func tags() async throws -> [TagSummary] {
        let (delay, shouldFail) = state.withLock { s -> (UInt64, Bool) in
            s.tagsCalls += 1
            return (s.delayNs, s.failTags)
        }
        if delay > 0 { try await Task.sleep(nanoseconds: delay) }
        if shouldFail { throw TransientReadFailure() }
        return state.withLock { $0.tags }
    }

    func read(id: String) async throws -> NoteDetail? {
        let note = state.withLock { $0.notes.first { $0.id == id } }
        guard let note else { return nil }
        return NoteDetail(summary: note, body: NoteBody(text: "Body of \(note.title)", present: true))
    }
}

private final class CountingJournal: JournalProtocol, @unchecked Sendable {
    struct Counts: Equatable, Sendable {
        var day = 0
        var month = 0
        var year = 0
        var reminders = 0
        var settings = 0
    }

    let base: Journal
    private let state = Mutex(Counts())

    init(base: Journal) { self.base = base }

    var counts: Counts { state.withLock { $0 } }
    func resetCounts() { state.withLock { $0 = Counts() } }

    func day(date: String) throws -> JournalDayRecord? {
        state.withLock { $0.day += 1 }
        return try base.day(date: date)
    }

    func month(year: Int64, month: UInt32, today: String) throws -> JournalMonthRecord {
        state.withLock { $0.month += 1 }
        return try base.month(year: year, month: month, today: today)
    }

    func year(year: Int64, today: String) throws -> JournalYearRecord {
        state.withLock { $0.year += 1 }
        return try base.year(year: year, today: today)
    }

    func reminders(date: String) throws -> [JournalReminder] {
        state.withLock { $0.reminders += 1 }
        return try base.reminders(date: date)
    }

    func settings() throws -> JournalSettingsRecord {
        state.withLock { $0.settings += 1 }
        return try base.settings()
    }

    func appendBlockSnapshot(date: String, snapshot: String) throws -> JournalEditResult {
        try base.appendBlockSnapshot(date: date, snapshot: snapshot)
    }
    func blockSnapshot(date: String, blockId: String) throws -> String? {
        try base.blockSnapshot(date: date, blockId: blockId)
    }
    func clearProperty(date: String, name: String) throws { try base.clearProperty(date: date, name: name) }
    func daysWithEntries(from: String, to: String) throws -> [String] { try base.daysWithEntries(from: from, to: to) }
    func deleteDay(date: String) throws -> Bool { try base.deleteDay(date: date) }
    func deleteReminder(id: String) throws { try base.deleteReminder(id: id) }
    func dismissReminder(id: String) throws { try base.dismissReminder(id: id) }
    func editDay(date: String, edit: BlockEdit) throws -> JournalEditResult { try base.editDay(date: date, edit: edit) }
    func entryId(date: String) throws -> String? { try base.entryId(date: date) }
    func heatmap(year: Int64) throws -> [JournalHeatmapEntry] { try base.heatmap(year: year) }
    func promoteDayMentionTokens(date: String) throws -> Bool { try base.promoteDayMentionTokens(date: date) }
    func removeProperty(date: String, name: String) throws { try base.removeProperty(date: date, name: name) }
    func renameProperty(date: String, from: String, to: String) throws {
        try base.renameProperty(date: date, from: from, to: to)
    }
    func resolveWikiTarget(target: String) throws -> WikiTargetMatch? { try base.resolveWikiTarget(target: target) }
    func sameDayEntries(date: String, today: String) throws -> [JournalMonthDayRecord] {
        try base.sameDayEntries(date: date, today: today)
    }
    func setAliases(date: String, aliases: [String]) throws -> [String] { try base.setAliases(date: date, aliases: aliases) }
    func setDefaultTemplate(templateId: String?) throws -> JournalSettingsRecord {
        try base.setDefaultTemplate(templateId: templateId)
    }
    func setProperty(date: String, name: String, valueJson: String) throws {
        try base.setProperty(date: date, name: name, valueJson: valueJson)
    }
    func setReminder(date: String, remindAt: String, note: String?) throws -> String {
        try base.setReminder(date: date, remindAt: remindAt, note: note)
    }
    func setTags(date: String, tags: [String]) throws -> [String] { try base.setTags(date: date, tags: tags) }
    func setWeekdayTemplate(weekday: UInt8, templateId: String?) throws -> JournalSettingsRecord {
        try base.setWeekdayTemplate(weekday: weekday, templateId: templateId)
    }
    func snoozeReminder(id: String, until: String) throws { try base.snoozeReminder(id: id, until: until) }
    func streak(today: String) throws -> JournalStreakRecord { try base.streak(today: today) }
    func templateFor(date: String) throws -> String? { try base.templateFor(date: date) }
    func seedFromTemplate(date: String, templateId: String, strings: JournalTemplateStrings) throws -> SeedOutcome {
        try base.seedFromTemplate(date: date, templateId: templateId, strings: strings)
    }
    func updateReminder(id: String, remindAt: String, note: String?) throws {
        try base.updateReminder(id: id, remindAt: remindAt, note: note)
    }
}

private func makeNote(_ id: String, title: String, folder: String? = nil, emoji: String? = nil) -> NoteSummary {
    NoteSummary(id: id, title: title, folderPath: folder, emoji: emoji, createdAt: nil, modifiedAt: nil, aliases: [])
}

// MARK: - 1. VaultLinkIndex & VaultLinkIndexStore

@MainActor
@Suite("Wave5 VaultLinkIndex parity & invalidation")
struct VaultLinkIndexTests {
    @Test("single-pass VaultLinkIndex matches legacy multi-pass output exactly")
    func singlePassParity() {
        let notes = [
            makeNote("n1", title: "Project Alpha", folder: "/Work/Specs/", emoji: "🚀"),
            makeNote("n2", title: "project alpha", folder: "Archive", emoji: "🔥"),
            makeNote("n3", title: "Café Notes", folder: "///", emoji: "icon:book"),
            makeNote("n4", title: "RootNote", folder: nil, emoji: "🌱"),
            makeNote("n5", title: "EmptyFolder", folder: "", emoji: nil)
        ]
        let tags = [
            TagSummary(name: "Later", noteCount: 2, color: "amber"),
            TagSummary(name: "Urgent", noteCount: 9, color: "red"),
            TagSummary(name: "Plain", noteCount: 5, color: "")
        ]

        let built = VaultLinkIndex.build(notes: notes, tags: tags)

        let expectedTitles = Set(notes.map { $0.title.lowercased() })
        let expectedPaths = Set(notes.map { WikiTarget.pathKey(of: $0) })
        let expectedIcons = Dictionary(
            notes.compactMap { note in ProjectIconValue.emoji(note.emoji).map { (note.title.lowercased(), $0) } },
            uniquingKeysWith: { first, _ in first }
        )
        let expectedMentions = EditorSuggestions.indexTitles(notes.map(\.title))
        let expectedColors = ["later": "amber", "urgent": "red"]
        let expectedTagNames = ["Urgent", "Plain", "Later"]

        #expect(built.titles == expectedTitles)
        #expect(built.paths == expectedPaths)
        #expect(built.noteIcons == expectedIcons)
        #expect(built.noteIcons["project alpha"] == "🚀", "first note emoji must win on duplicate titles")
        #expect(built.mentionIndex == expectedMentions)
        #expect(built.tagColors == expectedColors)
        #expect(built.tagNames == expectedTagNames)
    }

    @Test("concurrent Journal-style opens coalesce to one FFI fetch and warm opens share one index")
    func singleFlightCoalescingAndWarmShare() async {
        let notes = [makeNote("n1", title: "Alpha"), makeNote("n2", title: "Beta"), makeNote("n3", title: "Gamma")]
        let tags = [TagSummary(name: "work", noteCount: 3, color: "blue")]
        let reader = CountingVaultReader(notes: notes, tags: tags, delayNs: 20_000_000)
        let store = VaultLinkIndexStore(vaultId: "vault-a")

        let pages = (1...3).map { i in
            NoteReadViewModel(route: NoteRoute(id: "n\(i)"), reader: reader, linkIndexStore: store)
        }
        let tasks = pages.map { page in
            Task { await page.loadIfNeeded() }
        }
        for task in tasks {
            await task.value
        }

        #expect(reader.listCalls == 1, "3 concurrent pages must coalesce to 1 list() FFI call")
        #expect(reader.tagsCalls == 1, "3 concurrent pages must coalesce to 1 tags() FFI call")
        #expect(pages[0].linkIndex === pages[1].linkIndex)
        #expect(pages[1].linkIndex === pages[2].linkIndex)

        // Subsequent warm opens attach in O(1) with zero FFI calls.
        for _ in 0..<5 {
            let warm = NoteReadViewModel(route: NoteRoute(id: "n1"), reader: reader, linkIndexStore: store)
            #expect(warm.linkIndex === pages[0].linkIndex)
            await warm.loadIfNeeded()
        }
        #expect(reader.listCalls == 1)
        #expect(reader.tagsCalls == 1)
    }

    @Test("mutations, stale marks, sync finish, and vault isolation never serve stale or cross-vault data")
    func invalidationAndCrossVaultIsolation() async throws {
        let readerA = CountingVaultReader(
            notes: [makeNote("a1", title: "Alpha")],
            tags: [TagSummary(name: "work", noteCount: 1, color: "blue")]
        )
        let readerB = CountingVaultReader(
            notes: [makeNote("b1", title: "SecretVaultB")],
            tags: [TagSummary(name: "private", noteCount: 1, color: "rose")]
        )
        let storeA = VaultLinkIndexStore(vaultId: "vault-a")
        let storeB = VaultLinkIndexStore(vaultId: "vault-b")

        let modelA = NoteReadViewModel(route: NoteRoute(id: "a1"), reader: readerA, linkIndexStore: storeA)
        let modelB = NoteReadViewModel(route: NoteRoute(id: "b1"), reader: readerB, linkIndexStore: storeB)
        await modelA.loadIfNeeded()
        await modelB.loadIfNeeded()

        #expect(modelA.vaultTitles == ["alpha"])
        #expect(modelB.vaultTitles == ["secretvaultb"])
        #expect(!modelA.vaultTitles.contains("secretvaultb"))

        // Note created/renamed & tag recolored in Vault A.
        readerA.update(
            notes: [makeNote("a1", title: "AlphaRenamed"), makeNote("a2", title: "CreatedNote")],
            tags: [TagSummary(name: "work", noteCount: 2, color: "emerald")]
        )
        await modelA.reload(refreshVault: true)
        #expect(modelA.vaultTitles == ["alpharenamed", "creatednote"])
        #expect(modelA.tagColors["work"] == "emerald")

        // JournalStore.syncFinished invalidates the shared store so next open sees synced notes.
        let vault = try JournalTestVault()
        vault.store.context = JournalVaultContext(
            reader: readerA,
            filler: nil,
            writer: nil,
            editor: nil,
            metadataWriter: nil,
            search: nil,
            noteTasks: nil,
            linkIndexStore: storeA
        )
        readerA.update(
            notes: [makeNote("a1", title: "SyncedNote")],
            tags: [TagSummary(name: "synced", noteCount: 1, color: "amber")]
        )
        await vault.store.syncFinished()
        #expect(storeA.current == nil)

        let afterSync = NoteReadViewModel(route: NoteRoute(id: "a1"), reader: readerA, linkIndexStore: storeA)
        await afterSync.loadIfNeeded()
        #expect(afterSync.vaultTitles == ["syncednote"])
        #expect(afterSync.tagColors["synced"] == "amber")

        storeA.clear()
        #expect(storeA.current == nil)
    }

    @Test("invalidate mid-flight during load retries cleanly and publish cancels superseded in-flight task")
    func inFlightInvalidationRetriesAndPublishCancelsStale() async {
        let staleNotes = [makeNote("n1", title: "Stale")]
        let freshNotes = [makeNote("n1", title: "Fresh")]
        let tags = [TagSummary(name: "work", noteCount: 1, color: "blue")]
        let reader = CountingVaultReader(notes: staleNotes, tags: tags, delayNs: 40_000_000)
        let store = VaultLinkIndexStore(vaultId: "vault-race")

        let loadTask = Task { await store.load(using: reader, force: false) }
        try? await Task.sleep(nanoseconds: 10_000_000)
        reader.update(notes: freshNotes, tags: tags)
        store.invalidate()

        let result = await loadTask.value
        #expect(result != nil, "load must retry after mid-flight invalidation rather than returning nil")
        #expect(result?.index.titles == ["fresh"])
        #expect(store.current?.titles == ["fresh"])

        // Superseded in-flight load started before publish(equal) must be cancelled, not overwrite current.
        let readerStale = CountingVaultReader(notes: staleNotes, tags: tags, delayNs: 50_000_000)
        let raceLoad = Task { await store.load(using: readerStale, force: true) }
        try? await Task.sleep(nanoseconds: 10_000_000)
        store.publish(notes: freshNotes, tags: tags)
        let raceResult = await raceLoad.value
        #expect(raceResult?.index.titles == ["fresh"])
        #expect(store.current?.titles == ["fresh"])
    }

    @Test("transient list or tags failure does not permanently latch vaultNotesLoaded or vaultTagsLoaded")
    func transientFailureDoesNotLatch() async {
        let notes = [makeNote("n1", title: "Alpha")]
        let tags = [TagSummary(name: "work", noteCount: 1, color: "blue")]
        let reader = CountingVaultReader(notes: notes, tags: tags, failList: true, failTags: true)
        let store = VaultLinkIndexStore(vaultId: "vault-transient")

        let model = NoteReadViewModel(route: NoteRoute(id: "n1"), reader: reader, linkIndexStore: store)
        await model.loadIfNeeded()
        #expect(!model.vaultNotesLoaded)
        #expect(!model.vaultTagsLoaded)
        #expect(store.current == nil)

        reader.update(notes: notes, tags: tags, failList: false, failTags: false)
        await model.reload()
        #expect(model.vaultNotesLoaded)
        #expect(model.vaultTagsLoaded)
        #expect(model.vaultTitles == ["alpha"])
        #expect(model.tagColors["work"] == "blue")
    }
}

// MARK: - 2. CodeHighlighter Parity & Bounded Cache

@Suite("Wave5 CodeHighlighter parity & cache")
struct CodeHighlighterTests {
    @Test("tokens match exact expectations across all supported languages, Unicode, emoji, and CRLF")
    func tokensAndAttributesParity() {
        CodeHighlighter.clearCache()
        let samples: [(lang: String?, code: String, expectedKeyword: String?, expectedComment: String?)] = [
            ("typescript", "export async function fetchUser(id: number): Promise<User> {\n  // note\n  return `hi ${id}`\n}", "export", "// note"),
            ("python", "def greet(name: str):\n    # hello\n    return True", "def", "# hello"),
            ("swift", "struct Foo { let x = 0x1F_00 /* block */ }", "struct", "/* block */"),
            ("rust", "pub fn run() -> Result<(), ()> { Ok(()) // ok\n}", "pub", "// ok"),
            ("go", "func main() { var x = 42 // go\n}", "func", "// go"),
            ("java", "public class App { int n = 10; // java\n}", "public", "// java"),
            ("bash", "if [ \"$HOME\" ]; then echo 1 # sh\nfi", "if", "# sh"),
            ("sql", "SELECT id FROM notes WHERE id = 1 -- sql\n", "SELECT", "-- sql"),
            ("ruby", "def hi; return true # rb\nend", "def", "# rb"),
            ("yaml", "key: \"val\" # cfg\n", nil, "# cfg"),
            ("css", ".a { color: red; /* css */ }", nil, "/* css */"),
            ("html", "<div><!-- markup --></div>", nil, "<!-- markup -->"),
            ("json", "{\"ok\": true, \"n\": 3.14}", nil, nil),
            ("markdown", "# Heading\n\"quoted\" true", nil, nil),
            (nil, "plain text \"str\"", nil, nil),
            ("unknown-lang", "foo(1) // c1\n# c2\n/* c3 */", nil, "// c1")
        ]

        for sample in samples {
            let tokens = CodeHighlighter.tokens(sample.code, language: sample.lang)
            #expect(tokens.map(\.text).joined() == sample.code, "lossless text for \(sample.lang ?? "nil")")
            if let kw = sample.expectedKeyword {
                #expect(tokens.contains { $0.text == kw && $0.kind == .keyword }, "missing keyword \(kw)")
            }
            if let cm = sample.expectedComment {
                #expect(tokens.contains { $0.text == cm && $0.kind == .comment }, "missing comment \(cm)")
            }
            let attr = CodeHighlighter.attributed(sample.code, language: sample.lang)
            #expect(String(attr.characters) == sample.code)
        }
    }

    @Test("Unicode, emoji, CRLF, and trailing backslash inside unclosed string do not crash or lose text")
    func unicodeCRLFAndMalformedStrings() {
        let unicode = "let café = \"hello 🚀🌍\" // résumé\nfunc greet() { return café }"
        let unicodeTokens = CodeHighlighter.tokens(unicode, language: "swift")
        #expect(unicodeTokens.map(\.text).joined() == unicode)
        #expect(unicodeTokens.contains { $0.text == "\"hello 🚀🌍\"" && $0.kind == .string })
        #expect(unicodeTokens.contains { $0.text == "// résumé" && $0.kind == .comment })
        #expect(unicodeTokens.contains { $0.text == "greet" && $0.kind == .function })

        let unicodeAttr = CodeHighlighter.attributed(unicode, language: "swift", colorScheme: .dark)
        #expect(String(unicodeAttr.characters) == unicode)

        // CRLF line comment terminates at CRLF so the next line is highlighted.
        let crlf = "// comment\r\nconst x = 42\r\n"
        let crlfTokens = CodeHighlighter.tokens(crlf, language: "ts")
        #expect(crlfTokens.map(\.text).joined() == crlf)
        #expect(crlfTokens.contains { $0.text == "// comment" && $0.kind == .comment })
        #expect(crlfTokens.contains { $0.text == "const" && $0.kind == .keyword })
        #expect(crlfTokens.contains { $0.text == "42" && $0.kind == .constant })

        // Trailing backslash in unclosed string must not trap out-of-bounds.
        let trailingSlash = "const s = \"unterminated\\"
        let slashTokens = CodeHighlighter.tokens(trailingSlash, language: "ts")
        #expect(slashTokens.map(\.text).joined() == trailingSlash)

        // Non-hex Unicode numbers at index 0 and mid-string must never crash or infinite-loop.
        for sample in [
            "½ + 1",
            "٣ + 42",
            "1️⃣ first",
            "const x = ½ + ² + ٣ + ① + 1️⃣ + Ⅻ + 99"
        ] {
            let toks = CodeHighlighter.tokens(sample, language: "ts")
            #expect(toks.map(\.text).joined() == sample)
            let attr = CodeHighlighter.attributed(sample, language: "ts")
            #expect(String(attr.characters) == sample)
        }

        // Unterminated CRLF string advances identically in ASCII and Unicode paths.
        let asciiUnterminated = "\"abc\r\nconst x = 1"
        let unicodeUnterminated = "\"abé\r\nconst x = 1"
        let asciiToks = CodeHighlighter.tokens(asciiUnterminated, language: "ts")
        let unicodeToks = CodeHighlighter.tokens(unicodeUnterminated, language: "ts")
        #expect(asciiToks.map(\.kind) == unicodeToks.map(\.kind))
        #expect(asciiToks.first?.text == "\"abc\r\n")
        #expect(unicodeToks.first?.text == "\"abé\r\n")

        // Non-contiguous Cocoa-bridged NSString produces full tokens, not 0.
        let bridged = (NSString(string: "const bridged = 42") as String)
        let bridgedTokens = CodeHighlighter.tokens(bridged, language: "ts")
        #expect(bridgedTokens.map(\.text).joined() == "const bridged = 42")
        #expect(bridgedTokens.contains { $0.text == "const" && $0.kind == .keyword })
    }

    @Test("light and dark color schemes cache independently and VaultMediaCaches.clearAll clears cache")
    func themeCacheIsolationAndClear() {
        CodeHighlighter.clearCache()
        let snippet = "const answer = 42"
        let light = CodeHighlighter.attributed(snippet, language: "ts", colorScheme: .light)
        let dark = CodeHighlighter.attributed(snippet, language: "ts", colorScheme: .dark)
        let lightAgain = CodeHighlighter.attributed(snippet, language: "ts", colorScheme: .light)

        #expect(light == lightAgain)
        #expect(light != dark, "light and dark schemes must resolve distinct foreground colors")

        // Exercise LRU eviction beyond 128 entries.
        for i in 0..<150 {
            let s = "const v\(i) = \(i)"
            let out = CodeHighlighter.attributed(s, language: "ts", colorScheme: .light)
            #expect(String(out.characters) == s)
        }

        VaultMediaCaches.clearAll()
        let rebuilt = CodeHighlighter.attributed(snippet, language: "ts", colorScheme: .light)
        #expect(rebuilt == light)
    }
}

// MARK: - 3. JournalStore Active-Window Refresh & Deduplication

@MainActor
@Suite("Wave5 JournalStore active-window refresh", .serialized)
struct JournalStoreRefreshTests {
    @Test("refresh updates only active leased keys, evicts off-screen history, and revisits reload fresh")
    func activeWindowRefreshAndEviction() async throws {
        let vault = try JournalTestVault()
        let counting = CountingJournal(base: vault.journal)
        let store = JournalStore(
            core: counting,
            clock: JournalClock(pinned: "2099-06-15"),
            vaultId: "vault-journal-perf",
            executor: CoreExecutor()
        )

        // Simulate a long session visiting 60 days, 3 months, 3 years, and 15 reminder dates.
        for offset in 0..<60 {
            let day = JournalDates.adding(-offset, to: "2099-06-15")
            _ = await store.loadDay(day)
        }
        for month in 4...6 { _ = await store.loadMonth(year: 2099, month: month) }
        for year in 2097...2099 { _ = await store.loadYear(year) }
        for offset in 0..<15 {
            await store.loadReminders(JournalDates.adding(-offset, to: "2099-06-15"))
        }

        #expect(store.days.count == 60)
        #expect(store.months.count == 3)
        #expect(store.years.count == 3)
        #expect(store.reminders.count == 15)

        // Register visible Day screen (3-day pager window + 1 reminder) + Day Panel mini-month (1 month).
        let dayLease = UUID()
        let railLease = UUID()
        let visibleWindow: Set<String> = ["2099-06-14", "2099-06-15", "2099-06-16"]
        store.setActiveDays(visibleWindow, owner: dayLease)
        store.setActiveReminders(["2099-06-15"], owner: dayLease)
        store.setActiveMonths(["2099-06"], owner: railLease)

        counting.resetCounts()
        await store.refresh()

        let counts = counting.counts
        #expect(counts.day == 3, "expected 3 active day reads, got \(counts.day)")
        #expect(counts.month == 1, "expected 1 active month read, got \(counts.month)")
        #expect(counts.year == 0, "expected 0 inactive year reads, got \(counts.year)")
        #expect(counts.reminders == 1, "expected 1 active reminder read, got \(counts.reminders)")

        // Inactive keys were evicted.
        #expect(Set(store.days.keys) == visibleWindow)
        #expect(Set(store.months.keys) == ["2099-06"])
        #expect(store.years.isEmpty)
        #expect(Set(store.reminders.keys) == ["2099-06-15"])

        // Deduplicated .task(id: reloadKey): calling loadMonthIfNeeded right after refresh is a 0-query no-op.
        counting.resetCounts()
        let cachedMonth = await store.loadMonthIfNeeded(year: 2099, month: 6)
        #expect(cachedMonth != nil)
        #expect(counting.counts.month == 0, "loadMonthIfNeeded must not duplicate refresh()")

        // Revisit an evicted historical day after an external write: reloads fresh seamlessly.
        let evictedDay = "2099-05-01"
        #expect(!store.hasRead(evictedDay))
        try vault.write("arrived while away", on: evictedDay)
        let revisitedDay = await store.loadDay(evictedDay)
        #expect(revisitedDay?.wordCount == 3)

        // Revisit an evicted month and evicted year: loadMonthIfNeeded / loadYearIfNeeded reload fresh.
        counting.resetCounts()
        let may = await store.loadMonthIfNeeded(year: 2099, month: 5)
        let year2099 = await store.loadYearIfNeeded(2099)
        #expect(may?.entryCount == 1)
        #expect(year2099 != nil)
        #expect(counting.counts.month == 1)
        #expect(counting.counts.year == 1)

        // Subsequent call at the same generation is deduplicated.
        _ = await store.loadYearIfNeeded(2099)
        #expect(counting.counts.year == 1)

        store.releaseActiveDays(owner: dayLease)
        store.releaseActiveReminders(owner: dayLease)
        store.releaseActiveMonths(owner: railLease)
    }

    @Test("JournalDayPages restores evicted store.days after cover, refresh, and reappear")
    func dayPagesRestoreEvictedDaysOnReappear() async throws {
        let vault = try JournalTestVault()
        let day = JournalTestVault.today
        try vault.write("hello journal world", on: day)
        let reader = CountingVaultReader(notes: [], tags: [])
        vault.store.context = JournalVaultContext(
            reader: reader,
            filler: nil,
            writer: nil,
            editor: nil,
            metadataWriter: nil,
            search: nil,
            noteTasks: nil
        )

        let pages = JournalDayPages()
        let lease = UUID()
        let window = JournalDayScreen.window(around: day)
        vault.store.setActiveDays(Set(window), owner: lease)
        for d in window { await pages.build(d, store: vault.store) }
        #expect(pages.model(for: day) != nil)
        #expect(vault.store.cachedDay(day)?.wordCount == 3)

        // Simulate pushing a linked note / covering JournalDayScreen while another
        // surface (e.g. Day Panel rail) holds an active month lease -> onDisappear
        // releases day leases, and refresh evicts all 3 days.
        let railLease = UUID()
        vault.store.setActiveMonths(["2099-06"], owner: railLease)
        vault.store.releaseActiveDays(owner: lease)
        await vault.store.refresh()
        #expect(!vault.store.hasRead(day), "covered day should be evicted when lease is released")
        #expect(vault.store.cachedDay(day) == nil)
        #expect(pages.model(for: day) != nil, "pages still holds the existing page model")

        // Reappear: re-register lease and restore evicted days via both restoreEvicted and build.
        vault.store.setActiveDays(Set(window), owner: lease)
        await pages.restoreEvicted(in: window, store: vault.store)
        #expect(vault.store.hasRead(day))
        #expect(vault.store.cachedDay(day)?.wordCount == 3)

        // Also verify pages.build reloads when models[day] already exists but store evicted it.
        vault.store.releaseActiveDays(owner: lease)
        await vault.store.refresh()
        #expect(!vault.store.hasRead(day))
        await pages.build(day, store: vault.store)
        #expect(vault.store.hasRead(day))
        #expect(vault.store.cachedDay(day)?.wordCount == 3)
        vault.store.releaseActiveMonths(owner: railLease)
    }
}

// MARK: - 4. EmojiCatalog Thread-Safe Cache

@Suite("Wave5 EmojiCatalog cache")
struct EmojiCatalogCacheTests {
    @Test("repeated and concurrent loads return identical catalog without cross-bundle poisoning")
    func cachedAndConcurrentLoads() async {
        EmojiCatalog.clearCache()
        let first = EmojiCatalog.load()
        let second = EmojiCatalog.load()
        #expect(first == second)
        #expect(first.flatMap(\.entries).count > 1500)

        // A bundle without emoji.json returns empty and must not poison Bundle.main cache.
        let missing = EmojiCatalog.load(bundle: Bundle(for: NSString.self))
        #expect(missing.isEmpty)
        #expect(EmojiCatalog.load() == first)

        // Concurrent loads across tasks return identical results cleanly.
        let results = await withTaskGroup(of: Int.self) { group in
            for _ in 0..<8 {
                group.addTask { EmojiCatalog.load().flatMap(\.entries).count }
            }
            var counts: [Int] = []
            for await count in group { counts.append(count) }
            return counts
        }
        #expect(Set(results) == [first.flatMap(\.entries).count])
    }
}
