import Foundation
import MemryCore
import Observation

@MainActor
@Observable
final class VaultBrowseViewModel {
    /// Where the screen is. Four cases, and the two that mean "nothing to
    /// show" are deliberately not one: a vault that holds nothing is a fact,
    /// a vault that would not read is a failure.
    enum Phase: Equatable {
        case loading
        case ready(VaultOutline)
        /// Both reads succeeded and both were empty.
        case empty
        /// A read threw. **Never rendered as an empty vault.**
        case unreadable(UserFacingError)
    }

    private(set) var phase: Phase = .loading

    /// The reader in use. Internal so the wiring suite can assert that the
    /// production graph holds the **core** reader rather than something that
    /// behaves like it — five tiers shipped in Phase 3 fully tested behind
    /// fakes and never called.
    let reader: any NotesReading

    /// T237. The on-demand body fetch, handed down to `NoteReadView`.
    ///
    /// `nil` when this screen has no session to pull through. A note outside
    /// the first sync's thirty-day body window then stays unreadable, which is
    /// honest — the alternative is a button that cannot do anything.
    let filler: (any VaultFilling)?

    /// The write surface, or `nil` for a screen that has none.
    ///
    /// `nil` is not a policy either: a caller with no keychain to derive this
    /// device's identity from cannot write, and the affordances are hidden
    /// rather than shown failing. See `VaultWrite.swift`.
    let writer: (any NotesWriting)?
    /// The body write surface, `nil` on a vault with no identity to sign
    /// with — the same condition that leaves ``writer`` absent.
    let editor: (any BlockEditing)?
    /// The metadata write surface (title, icon, tags, properties, aliases).
    /// `nil` on a vault with no identity to sign with, like ``writer``.
    let metadataWriter: (any NoteMetadataWriting)?

    /// Full-text search over this vault, or `nil` when the index could be
    /// neither opened nor rebuilt.
    ///
    /// `nil` does not fail the screen: browsing a vault whose index is broken
    /// still works, and the search field falls back to matching titles in the
    /// outline this screen already holds.
    let search: VaultSearchViewModel?
    /// The raw search surface, for the reads that are not a query — the
    /// backlinks section (N800) is one.
    let searcher: (any VaultSearching)?
    /// The search sheet's recently opened results (#4322).
    let recents: (any SearchRecentsStoring)?
    /// The notes and days this device opened, Quick Open's empty list.
    let opens: (any NoteOpensStoring)?
    /// The task writes a note screen makes (TP054), `nil` without an
    /// identity to sign with, like ``writer``.
    let noteTasks: (any NoteTaskWriting)?

    /// The last failed write, for the screen to show and dismiss. Separate
    /// from ``phase`` because a failed write leaves the vault readable: the
    /// outline is still true, only the write did not happen.
    var writeFailure: UserFacingError?

    /// The vault's debounced sync request, asked after every write here. Set
    /// by the screen that owns this model; `nil` in tests.
    @ObservationIgnored var requestSync: (@MainActor () -> Void)?

    /// The root's Bookmarks and Tags sections. Secondary to the outline: a
    /// failed read leaves them as they were rather than failing the screen.
    private(set) var bookmarks: [BookmarkEntry] = []
    private(set) var tags: [TagSummary] = []
    /// Bumped when `loadDetails()` lands a changed preview snapshot. Detailed
    /// rows observe this via `detail(for:)` instead of eagerly formatting every
    /// note on `@MainActor`.
    private(set) var detailsRevision = 0
    @ObservationIgnored let detailCache = NoteRowDetailCache()

    /// Lazily formats and caches a single visible row's detailed preview.
    func detail(for noteId: String) -> NoteRowDetail? {
        _ = detailsRevision
        return detailCache.detail(for: noteId)
    }

    /// Vault-scoped shared lookup index so opening notes or journal days reuses
    /// one off-main-actor index instead of rebuilding 4× per-open tables.
    @ObservationIgnored let linkIndexStore: VaultLinkIndexStore

    private var hasLoaded = false
    @ObservationIgnored private var vaultListsStale = false
    @ObservationIgnored private var vaultListsGeneration = 0
    @ObservationIgnored private var detailsLoadGeneration = 0

    /// Notes and tags safe to seed a newly pushed `NoteReadView`. Empty while
    /// an in-note mutation is still refreshing the browse snapshot so a pushed
    /// note loads fresh instead of inheriting stale lists.
    var freshNotesForSeed: [NoteSummary] { vaultListsStale ? [] : (outline?.allNotes ?? []) }
    var freshTagsForSeed: [TagSummary] { vaultListsStale ? [] : tags }

    func markVaultListsStale() {
        vaultListsGeneration += 1
        vaultListsStale = true
        linkIndexStore.invalidate()
    }

    init(
        reader: any NotesReading,
        filler: (any VaultFilling)? = nil,
        writer: (any NotesWriting)? = nil,
        editor: (any BlockEditing)? = nil,
        metadataWriter: (any NoteMetadataWriting)? = nil,
        search: (any VaultSearching)? = nil,
        recents: (any SearchRecentsStoring)? = nil,
        opens: (any NoteOpensStoring)? = nil,
        noteTasks: (any NoteTaskWriting)? = nil,
        linkIndexStore: VaultLinkIndexStore? = nil
    ) {
        self.reader = reader
        self.noteTasks = noteTasks
        self.filler = filler
        self.writer = writer
        self.editor = editor
        self.metadataWriter = metadataWriter
        self.searcher = search
        self.recents = recents
        self.opens = opens
        self.search = search.map { VaultSearchViewModel(search: $0, source: "notes_list") }
        self.linkIndexStore = linkIndexStore ?? VaultLinkIndexStore()
    }

    /// The production initializer. `AuthRootView` -> `VaultListView` ->
    /// `VaultFillView` -> `NotesListView` reaches this and nothing else.
    convenience init(
        vault: Vault,
        executor: CoreExecutor,
        filler: (any VaultFilling)? = nil,
        store: (any SecureStore)? = nil,
        semantic: SemanticSearch? = nil,
        sharedSearch: SharedVaultSearch = .unshared,
        linkIndexStore: VaultLinkIndexStore? = nil
    ) {
        self.init(
            reader: CoreNotesReader(vault: vault, executor: executor),
            filler: filler,
            // No store, no identity, no writes — and no buttons offering them.
            writer: store.map { CoreNotesWriter(vault: vault, store: $0, executor: executor) },
            editor: store.map { CoreBlockEditor(vault: vault, store: $0, executor: executor) },
            metadataWriter: store.map {
                CoreNoteMetadataWriter(vault: vault, store: $0, executor: executor)
            },
            // A vault whose index will not open is still a vault worth
            // browsing, so this failure is absorbed into "no full-text search"
            // rather than into "no screen".
            search: sharedSearch.resolve(vault: vault, executor: executor, semantic: semantic),
            recents: CoreSearchRecents(vault: vault, executor: executor),
            opens: CoreNoteOpens(vault: vault, executor: executor),
            noteTasks: store.map { CoreNoteTasks(vault: vault, store: $0, executor: executor) },
            linkIndexStore: linkIndexStore ?? VaultLinkIndexStore(vaultId: vault.id())
        )
    }

    /// The loaded hierarchy, or `nil` in every other phase.
    ///
    /// A pure read of the snapshot: route resolution uses it, so a restored
    /// navigation path resolves without a row existing.
    var outline: VaultOutline? {
        guard case let .ready(outline) = phase else { return nil }
        return outline
    }

    /// Loads once per screen. `.task` fires again whenever the view is
    /// re-identified, and re-reading the whole vault each time would be two
    /// FFI crossings for a screen that already has its answer.
    func loadIfNeeded() async {
        guard !hasLoaded else { return }
        await load()
    }

    /// What the retry button calls.
    func reload() async {
        await load()
    }

    /// Re-reads a loaded outline when the list comes back on screen, so a note
    /// made elsewhere (the Inbox files into folders) shows without a relaunch.
    /// Quiet: no loading phase, and a failed read keeps the outline it had.
    /// An empty vault re-reads too: a first sync fills it while it is shown.
    func refresh() async {
        switch phase {
        case .ready, .empty: break
        case .loading, .unreadable: return
        }
        let generation = vaultListsGeneration
        guard let folders = try? await reader.folders(), let notes = try? await reader.list() else { return }
        let nextPhase: Phase = folders.isEmpty && notes.isEmpty ? .empty : .ready(.build(folders: folders, notes: notes))
        // Preserve the existing `VaultOutline` (and its warm sort/row cache)
        // when nothing changed on a tab switch or return from a note.
        if phase != nextPhase {
            phase = nextPhase
        }
        if await loadShortcuts(), generation == vaultListsGeneration {
            vaultListsStale = false
            linkIndexStore.publish(notes: notes, tags: tags)
        }
    }

    @discardableResult
    private func loadShortcuts() async -> Bool {
        do {
            bookmarks = try await reader.bookmarks()
            tags = try await reader.tags()
            return true
        } catch {
            Log.storage.error("this vault's bookmarks or tags could not be read", .code(ErrorMapping.userFacing(error).code))
            return false
        }
    }

    /// Re-reads the detailed rows' raw previews and tags off `@MainActor`.
    /// Visible rows lazily format `NoteRowDetail` through `detail(for:)`.
    func loadDetails() async {
        detailsLoadGeneration += 1
        let generation = detailsLoadGeneration
        do {
            let rows = try await reader.listDetails()
            try Task.checkCancellation()
            guard generation == detailsLoadGeneration else { return }
            let previous = detailCache.rawSnapshot
            let diff = await Task.detached(priority: .userInitiated) {
                NoteRowDetailCache.diff(rows: rows, against: previous)
            }.value
            try Task.checkCancellation()
            guard generation == detailsLoadGeneration else { return }
            guard diff.changed else { return }
            detailCache.replace(with: diff.indexed, removedIds: diff.removedIds)
            detailsRevision += 1
        } catch is CancellationError {
            return
        } catch {
            Log.storage.error("this vault's note previews could not be read", .code(ErrorMapping.userFacing(error).code))
        }
    }

    private func load() async {
        hasLoaded = true
        phase = .loading
        let generation = vaultListsGeneration
        let folders: [FolderSummary]
        let notes: [NoteSummary]
        do {
            folders = try await reader.folders()
            notes = try await reader.list()
        } catch is CancellationError {
            hasLoaded = false
            return
        } catch {
            let mapped = ErrorMapping.userFacing(error)
            Log.storage.error("this vault's folders and notes could not be read", .code(mapped.code))
            // Retryable, so the next attempt is a real attempt.
            hasLoaded = false
            // **Not** `.empty`. The vault may hold ninety-four notes.
            phase = .unreadable(mapped)
            return
        }
        Log.storage.info("read a vault outline", .count(notes.count))
        guard !folders.isEmpty || !notes.isEmpty else {
            phase = .empty
            if generation == vaultListsGeneration {
                vaultListsStale = false
                linkIndexStore.publish(notes: [], tags: [])
            }
            return
        }
        phase = .ready(.build(folders: folders, notes: notes))
        if await loadShortcuts(), generation == vaultListsGeneration {
            vaultListsStale = false
            linkIndexStore.publish(notes: notes, tags: tags)
        }
    }
}
