import Foundation
import MemryCore
import Synchronization
import Testing

@testable import Memry

// T157. One note, read-only, and the one rule with teeth.
//
// **Four outcomes, four screens.** A read that threw, a read that returned
// `nil`, a body this device has not pulled, and a body the user left empty are
// four different facts, and this suite asserts each one against the other
// three rather than only against itself. Collapsing any pair reports an unread
// note as an empty one — the failure `domain/reads.rs` says its whole module
// was written against, and the failure this project has already shipped twice
// in another costume.
//
// **A preview is not a render** (spec-defect 125, Kaan's decision). The body is
// `extract_text` output, so `# Heading` is the text of a heading and
// `**bold**` is literal. The suite pins that the string crosses **verbatim**,
// because the tempting bug here is a helpful markdown pass that makes the
// preview look right and makes it lie.
//
// The source-structure half runs off `#filePath`, so it runs on a simulator or
// a Mac and genuinely **skips** on a device where the checkout is absent.
// `.enabled(if:)` skips; `#require` would have failed (spec-defect 115).

private struct NotScripted: Error {}
private struct NoteUnreadable: Error {}

/// A scripted reader for one note.
///
/// `folders()` and `list()` **throw**: nothing in this suite browses, so a
/// note screen that started listing a vault must be visible here rather than
/// quietly satisfied (`contracts/core-api.md`, the fake rule).
private final class ScriptedNoteReader: NotesReading, @unchecked Sendable {
    private let answer: Result<NoteDetail?, any Error>
    private let calls = Mutex<[String]>([])

    init(_ answer: Result<NoteDetail?, any Error>) {
        self.answer = answer
    }

    var callLog: [String] { calls.withLock { $0 } }

    func folders() async throws -> [FolderSummary] { throw NotScripted() }

    func list() async throws -> [NoteSummary] { throw NotScripted() }

    func read(id: String) async throws -> NoteDetail? {
        calls.withLock { $0.append("read:\(id)") }
        return try answer.get()
    }
}

/// A reader with scripted folders and notes, for the Move to sheet (#2909).
private struct FolderedReader: NotesReading {
    var configured: [FolderSummary] = []
    var notes: [NoteSummary] = []
    var listFails = false

    func folders() async throws -> [FolderSummary] { configured }
    func list() async throws -> [NoteSummary] {
        if listFails { throw NotScripted() }
        return notes
    }

    func read(id: String) async throws -> NoteDetail? { nil }
}

private func folder(_ path: String, parent: String? = nil) -> FolderSummary {
    FolderSummary(path: path, parentPath: parent, name: path, icon: nil)
}

private func note(_ id: String, in folderPath: String?) -> NoteSummary {
    NoteSummary(id: id, title: id, folderPath: folderPath, emoji: nil, createdAt: nil, modifiedAt: nil, aliases: [])
}

private func summary(_ id: String, title: String = "A note") -> NoteSummary {
    NoteSummary(id: id, title: title, folderPath: nil, emoji: nil, createdAt: nil, modifiedAt: nil, aliases: [])
}

private func detail(
    _ id: String = "n1",
    title: String = "A note",
    text: String = "",
    present: Bool = true
) -> NoteDetail {
    NoteDetail(summary: summary(id, title: title), body: NoteBody(text: text, present: present))
}

/// Reports, from inside each read, what the page was showing while it ran.
private final class PhaseProbeReader: NotesReading, @unchecked Sendable {
    var probe: (@MainActor () -> String)?
    private(set) var seen: [String] = []

    func folders() async throws -> [FolderSummary] { throw NotScripted() }

    func list() async throws -> [NoteSummary] { throw NotScripted() }

    func read(id: String) async throws -> NoteDetail? {
        if let probe { seen.append(await probe()) }
        return detail(id)
    }
}

/// Refuses work in a cancelled task, as `CoreExecutor.run` does for a read
/// still queued when its `.task` is cancelled. `readStarted` lets the note read
/// itself through, as the executor does for work already running.
private struct CancellingReader: NotesReading {
    var readStarted = false

    func folders() async throws -> [FolderSummary] { throw NotScripted() }

    func list() async throws -> [NoteSummary] { throw NotScripted() }

    func read(id: String) async throws -> NoteDetail? {
        if !readStarted { try Task.checkCancellation() }
        return detail(id)
    }

    func blocks(id: String) async throws -> [Block]? {
        try Task.checkCancellation()
        return [Block(id: "b1", kind: "paragraph", depth: 0, props: [], inline: [])]
    }

    func metadata(id: String) async throws -> NoteMetadata? {
        try Task.checkCancellation()
        return NoteMetadata(tags: ["work"], properties: [], aliases: [], icon: nil, coverJson: nil, tagFields: [])
    }
}

/// Tracks single-pass `openBundle` and vault list/tag calls to prove body-edit
/// reloads do not re-fetch vault-wide notes or tags.
private final class BundleCountingReader: NotesReading, @unchecked Sendable {
    private let counts = Mutex<[String: Int]>([:])
    private let bundle: NoteReadBundle
    private let notes: [NoteSummary]
    private let vaultTags: [TagSummary]

    init(bundle: NoteReadBundle, notes: [NoteSummary], tags: [TagSummary]) {
        self.bundle = bundle
        self.notes = notes
        self.vaultTags = tags
    }

    func count(_ name: String) -> Int { counts.withLock { $0[name] ?? 0 } }
    private func bump(_ name: String) { counts.withLock { $0[name, default: 0] += 1 } }

    func folders() async throws -> [FolderSummary] { [] }
    func list() async throws -> [NoteSummary] { bump("list"); return notes }
    func tags() async throws -> [TagSummary] { bump("tags"); return vaultTags }
    func read(id: String) async throws -> NoteDetail? { bump("read"); return bundle.detail }
    func openBundle(id: String) async throws -> NoteBundleRead { bump("openBundle"); return .loaded(bundle) }
}

/// `@MainActor` because ``NoteReadViewModel`` is: a view model that a view
/// mutates during `body` has no business being reachable from anywhere else.
@MainActor
private func makeModel(_ answer: Result<NoteDetail?, any Error>, id: String = "n1")
    -> (NoteReadViewModel, ScriptedNoteReader) {
    let reader = ScriptedNoteReader(answer)
    return (NoteReadViewModel(route: NoteRoute(id: id), reader: reader), reader)
}

/// What the user would see, as a comparable key: which screen, and which body.
///
/// Deliberately **not** the phase's payload. A key that included `NoteDetail`
/// would stay distinct for an unpulled and an empty body even if both rendered
/// the same screen, and would pass under the exact bug it is written for.
@MainActor
private func outcomeKey(_ model: NoteReadViewModel) -> String {
    let screen: String
    switch model.phase {
    case .loading: screen = "loading"
    case .ready: screen = "ready"
    case .missing: screen = "missing"
    case .unreadable: screen = "unreadable"
    }
    return "\(screen)/\(String(describing: model.preview))"
}

@MainActor
@Suite("T157 note read")
struct NoteReadTests {
    // MARK: Post-edit reload (#2673)

    @Test("a reload of a note on screen keeps the page up, so its open sheets survive")
    func aReloadKeepsThePageReady() async {
        let reader = PhaseProbeReader()
        let model = NoteReadViewModel(route: NoteRoute(id: "n1"), reader: reader)
        await model.loadIfNeeded()
        reader.probe = { outcomeKey(model) }
        await model.reload()
        #expect(reader.seen.allSatisfy { $0.hasPrefix("ready/") }, "seen: \(reader.seen)")
        #expect(reader.seen.count == 1)
    }

    // MARK: Cancelled refresh (TestFlight feedback, "Cancelled. Try again")

    @Test(
        "a refresh cancelled by the next sync pass keeps the note, its blocks and its tags",
        arguments: [false, true]
    )
    func aCancelledRefreshKeepsTheNote(readStarted: Bool) async {
        let reader = CancellingReader(readStarted: readStarted)
        let model = NoteReadViewModel(route: NoteRoute(id: "n1"), reader: reader)
        await model.loadIfNeeded()
        #expect(model.blocks.count == 1)

        let refresh = Task { @MainActor in await model.refreshFromRemote() }
        refresh.cancel()
        await refresh.value

        #expect(outcomeKey(model).hasPrefix("ready/"))
        #expect(model.blocks.count == 1)
        #expect(model.metadata?.tags == ["work"])
    }

    @Test("a first read cancelled before it ran is not an unreadable note, and the next pass shows it")
    func aCancelledFirstReadIsNotAnError() async {
        let model = NoteReadViewModel(route: NoteRoute(id: "n1"), reader: CancellingReader())

        let open = Task { @MainActor in await model.loadIfNeeded() }
        open.cancel()
        await open.value
        #expect(outcomeKey(model).hasPrefix("loading/"))

        await model.refreshFromRemote()
        #expect(outcomeKey(model).hasPrefix("ready/"))
    }

    // MARK: Move to (#2909)

    @Test("the move sheet offers configured and note-derived folders, sorted by path")
    func theMoveSheetOffersTheTreeFolders() async {
        let reader = FolderedReader(
            configured: [folder("work"), folder("work/plans", parent: "work")],
            notes: [note("n2", in: "inbox"), note("n3", in: "work")]
        )
        let model = NoteReadViewModel(route: NoteRoute(id: "n1"), reader: reader)
        #expect(await model.moveDestinations().map(\.path) == ["inbox", "work", "work/plans"])
    }

    @Test("folders that exist only through note paths are offered, ancestors included")
    func noteDerivedFoldersAreOffered() async {
        let reader = FolderedReader(notes: [note("n2", in: "a/b")])
        let model = NoteReadViewModel(route: NoteRoute(id: "n1"), reader: reader)
        #expect(await model.moveDestinations().map(\.path) == ["a", "a/b"])
    }

    @Test("a note list that fails to read leaves the configured folders")
    func aFailedListLeavesTheConfiguredFolders() async {
        let reader = FolderedReader(configured: [folder("work")], listFails: true)
        let model = NoteReadViewModel(route: NoteRoute(id: "n1"), reader: reader)
        #expect(await model.moveDestinations().map(\.path) == ["work"])
    }

    @Test("a folder read that fails leaves the vault root, rather than failing the sheet")
    func aFailedFolderReadLeavesTheRoot() async {
        let (model, _) = makeModel(.success(nil))
        #expect(await model.moveDestinations().isEmpty)
    }

    // MARK: The four outcomes, each against the other three

    @Test("a read that throws is unreadable — never missing, and never an empty note")
    func aThrownReadIsUnreadable() async {
        let (model, _) = makeModel(.failure(NoteUnreadable()))
        await model.loadIfNeeded()
        #expect(model.phase != .missing)
        #expect(model.preview == nil)
        guard case .unreadable = model.phase else {
            Issue.record("a read that threw must render as a failure")
            return
        }
    }

    @Test("a read that returns nil is missing — never a failure, and never an empty note")
    func aNilReadIsMissing() async {
        let (model, _) = makeModel(.success(nil))
        await model.loadIfNeeded()
        #expect(model.phase == .missing)
        #expect(model.preview == nil)
    }

    @Test("a body this device has not pulled is not an empty note")
    func anUnpulledBodyIsNotEmpty() async {
        let (model, _) = makeModel(.success(detail(text: "", present: false)))
        await model.loadIfNeeded()
        #expect(model.preview == .notPulled)
        #expect(model.preview != .empty)
        #expect(model.phase != .missing)
    }

    @Test("a body the user left empty is not an unpulled one")
    func anEmptyBodyIsNotUnpulled() async {
        let (model, _) = makeModel(.success(detail(text: "", present: true)))
        await model.loadIfNeeded()
        #expect(model.preview == .empty)
        #expect(model.preview != .notPulled)
        #expect(model.phase != .missing)
    }

    @Test("the four outcomes are four distinct answers, pairwise")
    func theFourOutcomesAreDistinct() async {
        var seen: [String] = []
        for answer in [
            Result<NoteDetail?, any Error>.failure(NoteUnreadable()),
            .success(nil),
            .success(detail(text: "", present: false)),
            .success(detail(text: "", present: true))
        ] {
            let (model, _) = makeModel(answer)
            await model.loadIfNeeded()
            seen.append(outcomeKey(model))
        }
        #expect(Set(seen).count == 4, "two of the four outcomes render the same way")
    }

    // MARK: The preview is a preview

    @Test("the body crosses verbatim — extract_text markers are text, not markdown")
    func theBodyIsNotParsed() async {
        // Exactly what §12.1.3 produces: a clamped heading marker, a bullet, a
        // numbered item that is always `1. `, and formatting that is already
        // gone. Nothing here may be interpreted.
        let text = "# Heading\n- a bullet\n1. an item\n**not bold**\n`not code`"
        let (model, _) = makeModel(.success(detail(text: text)))
        await model.loadIfNeeded()
        #expect(model.preview == .text(text))
    }

    @Test("text wins over present, so a body that arrived with text is never reported as absent")
    func textWinsOverPresent() {
        #expect(NoteBodyPreview.of(NoteBody(text: "words", present: false)) == .text("words"))
        #expect(NoteBodyPreview.of(NoteBody(text: "words", present: true)) == .text("words"))
        // And `present` decides only where there is nothing to show.
        #expect(NoteBodyPreview.of(NoteBody(text: "", present: false)) == .notPulled)
        #expect(NoteBodyPreview.of(NoteBody(text: "", present: true)) == .empty)
    }

    // MARK: Retry, titles, routes

    @Test("a failed read stays retryable, so the retry button is a real attempt")
    func aFailedReadIsRetried() async {
        let (model, reader) = makeModel(.failure(NoteUnreadable()))
        await model.loadIfNeeded()
        await model.loadIfNeeded()
        #expect(reader.callLog == ["read:n1", "read:n1"])
    }

    @Test("a note that read is read once, never once per render")
    func aSuccessfulReadHappensOnce() async {
        let (model, reader) = makeModel(.success(detail(text: "words")))
        await model.loadIfNeeded()
        await model.loadIfNeeded()
        _ = model.preview
        #expect(reader.callLog == ["read:n1"])
    }

    @Test("a missing note is not re-read on every render either")
    func aMissingNoteIsReadOnce() async {
        let (model, reader) = makeModel(.success(nil))
        await model.loadIfNeeded()
        await model.loadIfNeeded()
        #expect(reader.callLog == ["read:n1"])
    }

    @Test("an untitled note says so, in the same words the row does")
    func anUntitledNoteIsNamed() async {
        let (untitled, _) = makeModel(.success(detail(title: "", text: "words")))
        await untitled.loadIfNeeded()
        #expect(untitled.displayTitle == "Untitled note")

        let (named, _) = makeModel(.success(detail(title: "Quarterly", text: "words")))
        await named.loadIfNeeded()
        #expect(named.displayTitle == "Quarterly")
    }

    @Test("the route carries the id and nothing else, and survives a restored path")
    func aNoteRouteIsCodable() throws {
        let route = NoteRoute(id: "note-0123456789abcdef")
        let data = try JSONEncoder().encode(route)
        #expect(try JSONDecoder().decode(NoteRoute.self, from: data) == route)
    }

    @Test("the route's id is what is read, not something derived from a row")
    func theRouteIdIsWhatIsRead() async {
        let (model, reader) = makeModel(.success(detail()), id: "note-abc")
        await model.loadIfNeeded()
        #expect(reader.callLog == ["read:note-abc"])
    }

    @Test("openBundle loads in one crossing and body-edit reload skips vault list and tags")
    func openBundleAndReloadSkipVaultWideRefetch() async {
        let seededNotes = [summary("n1", title: "Alpha"), summary("n2", title: "Beta")]
        let seededTags = [TagSummary(name: "work", noteCount: 3, color: "blue")]
        let block = Block(id: "b1", kind: "paragraph", depth: 0, props: [], inline: [])
        let bundle = NoteReadBundle(
            detail: detail("n1", title: "Alpha", text: "Hello", present: true),
            file: nil,
            blocks: [block],
            tables: [:],
            comments: [],
            metadata: NoteMetadata(tags: ["work"], properties: [], aliases: [], icon: nil, coverJson: nil, tagFields: []),
            attachments: [:],
            taskCards: [:]
        )
        let reader = BundleCountingReader(bundle: bundle, notes: seededNotes, tags: seededTags)
        let model = NoteReadViewModel(
            route: NoteRoute(id: "n1"),
            reader: reader,
            initialNotes: seededNotes,
            initialTags: seededTags
        )

        await model.loadIfNeeded()
        #expect(reader.count("openBundle") == 1)
        #expect(reader.count("read") == 0)
        #expect(reader.count("list") == 0)
        #expect(reader.count("tags") == 0)
        #expect(model.blocks == [block])
        #expect(model.vaultTitles == ["alpha", "beta"])
        #expect(model.vaultTagNames == ["work"])

        // Plain body-edit reload skips vault list/tags refetch.
        await model.reload()
        #expect(reader.count("openBundle") == 2)
        #expect(reader.count("list") == 0)
        #expect(reader.count("tags") == 0)

        // Sync/vault-mutating reload refreshes vault list and tags.
        await model.reload(refreshVault: true)
        #expect(reader.count("openBundle") == 3)
        #expect(reader.count("list") == 1)
        #expect(reader.count("tags") == 1)
    }

    @Test("marking browse lists stale suppresses initial seeding until refresh completes")
    func browseStaleFlagSuppressesStaleSeedsUntilRefreshed() async {
        let seededNotes = [summary("n1", title: "Alpha")]
        let seededTags = [TagSummary(name: "work", noteCount: 1, color: "blue")]
        let bundle = NoteReadBundle(
            detail: detail("n1", title: "Alpha", text: "Hello", present: true),
            file: nil,
            blocks: [],
            tables: [:],
            comments: [],
            metadata: nil,
            attachments: [:],
            taskCards: [:]
        )
        let reader = BundleCountingReader(bundle: bundle, notes: seededNotes, tags: seededTags)
        let browse = VaultBrowseViewModel(reader: reader)

        await browse.loadIfNeeded()
        #expect(browse.freshNotesForSeed.map(\.id) == ["n1"])
        #expect(browse.freshTagsForSeed.map(\.name) == ["work"])

        browse.markVaultListsStale()
        #expect(browse.freshNotesForSeed.isEmpty, "stale browse lists must not seed a newly pushed NoteReadView")
        #expect(browse.freshTagsForSeed.isEmpty)

        await browse.refresh()
        #expect(browse.freshNotesForSeed.map(\.id) == ["n1"])
        #expect(browse.freshTagsForSeed.map(\.name) == ["work"])
    }
}

/// This screen's own sources, located from `#filePath`.
private enum NoteReadSources {
    static var readable: Bool {
        FileManager.default.fileExists(atPath: readView) &&
            FileManager.default.fileExists(atPath: notesList) &&
            FileManager.default.fileExists(atPath: notesRows)
    }

    private static var featureRoot: URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("Memry/Features/Notes", isDirectory: true)
    }

    static var readView: String {
        featureRoot.appendingPathComponent("NoteReadView.swift").path
    }

    static var notesList: String {
        featureRoot.appendingPathComponent("NotesListView.swift").path
    }

    static var readDialogs: String {
        featureRoot.appendingPathComponent("NoteReadDialogs.swift").path
    }

    /// The rows moved out of `NotesListView.swift` in the line-ceiling split.
    static var notesRows: String {
        featureRoot.appendingPathComponent("NotesListRows.swift").path
    }

    static func source(_ path: String) throws -> String {
        try String(contentsOfFile: path, encoding: .utf8)
    }

    /// The file with its `//` comment lines removed.
    ///
    /// The forbidden-API check below must fire on **code**, not on a file
    /// header that names the very APIs it is explaining it does not use — that
    /// is a test that punishes documentation and proves nothing.
    static func code(_ path: String) throws -> String {
        try source(path)
            .split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }
}

/// The structural half: that the screen is reachable, and that it stayed a
/// preview.
@Suite("T157 note read source structure")
struct NoteReadSourceTests {
    @Test(
        "the note rows push a value route, so the one registration resolves them",
        .enabled(if: NoteReadSources.readable, "the checkout is not present on a device")
    )
    func theRowsPushAValueRoute() throws {
        let notesList = try NoteReadSources.source(NoteReadSources.notesList)
        let rows = try NoteReadSources.source(NoteReadSources.notesRows)
        #expect(rows.contains("NavigationLink(value: NoteRoute(id: note.id))"))
        // The destination is built from the browse model's own reader, which
        // on the production graph is `CoreNotesReader`. A second reader minted
        // here would be a second path into the core with its own lifetime.
        // T237 added the filler and Phase 5 added the wiki-link push, so the
        // call is now spread over several lines. The rule is unchanged, and
        // the assertions are the arguments rather than one formatting of them
        // — a source check that breaks on a line wrap is a check about layout.
        #expect(notesList.contains("reader: model.reader"))
        #expect(notesList.contains("filler: model.filler"))
        // The push is handed down for the same reason the destination is
        // registered once: a wiki link must resolve against that registration
        // rather than a second one declared inside the read screen.
        #expect(notesList.contains("open: { path.append($0) }"))
    }

    @Test(
        "the move sheet is handed the folders the model read (#2909)",
        .enabled(if: NoteReadSources.readable, "the checkout is not present on a device")
    )
    func theMoveSheetIsHandedTheFolders() throws {
        let dialogs = try NoteReadSources.source(NoteReadSources.readDialogs)
        #expect(dialogs.contains("folders: moveFolders"))
        #expect(dialogs.contains("moveFolders = await model.moveDestinations()"))
    }

    @Test(
        "the read screen parses no markdown and hosts no editor",
        .enabled(if: NoteReadSources.readable, "the checkout is not present on a device")
    )
    func theScreenStaysAPreview() throws {
        let source = try NoteReadSources.code(NoteReadSources.readView)
        // §12.1.2: a non-desktop client neither parses nor serialises markdown
        // here, and the iOS app hosts no web editor. Each of these breaks that.
        for forbidden in [
            "AttributedString(markdown",
            "markdown:",
            "WKWebView",
            "WebView",
            "encodeState"
        ] {
            #expect(source.contains(forbidden) == false, "\(forbidden) in NoteReadView.swift")
        }
    }
}
