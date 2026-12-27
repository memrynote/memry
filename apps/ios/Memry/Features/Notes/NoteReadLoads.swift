import Foundation
import MemryCore

// The reads that follow a note's read, split from `NoteRead.swift`. Each
// answers `nil` when its task was cancelled, so the page keeps what it drew.

extension NoteReadViewModel {
    /// Every attachment-bearing block's binding. One that cannot be resolved
    /// is logged and left out.
    func readAttachments() async -> [String: BlockAttachment]? {
        var bound: [String: BlockAttachment] = [:]
        for url in Self.attachmentUrls(in: blocks) {
            do {
                bound[url] = try await reader.attachmentForBlock(id: route.id, url: url)
            } catch {
                if Task.isCancelled { return nil }
                let mapped = ErrorMapping.userFacing(error)
                Log.storage.error("an attachment could not be resolved", .code(mapped.code))
            }
        }
        return bound
    }

    /// A task block the vault holds no task for draws from its own props.
    func readTaskCards() async -> [String: TaskCard]? {
        var cards: [String: TaskCard] = [:]
        for block in blocks where block.kind == "taskBlock" {
            guard let id = block.props.first(where: { $0.name == "taskId" })?.value, !id.isEmpty
            else { continue }
            if let card = try? await reader.task(id: id) { cards[id] = card }
        }
        return Task.isCancelled ? nil : cards
    }

    /// A failure answers an empty list: not seeing a comment is much smaller
    /// than not seeing the note.
    func readComments() async -> [ReviewComment]? {
        do {
            return try await reader.comments(id: route.id)
        } catch {
            if Task.isCancelled { return nil }
            let mapped = ErrorMapping.userFacing(error)
            Log.storage.error("this note's review comments could not be read", .code(mapped.code))
            return []
        }
    }

    /// The structure of every table in the body.
    ///
    /// A table that will not read is **left out rather than emptied**, and
    /// the view draws its placeholder: an empty `TableContent` would claim
    /// the note holds a table with no rows, which is a different note.
    func readTables() async -> [String: TableContent]? {
        var loaded: [String: TableContent] = [:]
        for block in blocks where block.kind == "table" {
            guard let blockId = block.id else { continue }
            do {
                if let table = try await reader.table(id: route.id, blockId: blockId) {
                    loaded[blockId] = table
                }
            } catch {
                if Task.isCancelled { return nil }
                let mapped = ErrorMapping.userFacing(error)
                Log.storage.error("a table in this note could not be read", .code(mapped.code))
            }
        }
        return loaded
    }

    /// The vault's notes, for the wiki-link search (N602).
    ///
    /// A failure answers an empty list rather than failing the screen: not
    /// being able to search for a link is much smaller than not being able to
    /// read the note.
    func readVaultNotes() async -> [NoteSummary]? {
        do {
            return try await reader.list()
        } catch {
            if Task.isCancelled { return nil }
            Log.storage.error("the vault's notes could not be listed for linking")
            return []
        }
    }

    /// Every tag summary in the vault. A failure answers `nil` so the drawn
    /// colours stay intact.
    func readVaultTagSummaries() async -> [TagSummary]? {
        do {
            return try await reader.tags()
        } catch {
            if Task.isCancelled { return nil }
            Log.storage.error("the vault's tag colours could not be read")
            return nil
        }
    }

    func refreshReviewMarks() {
        guard !comments.isEmpty else {
            if !shownComments.isEmpty { shownComments = [] }
            if !unambiguousReviewMarks.isEmpty { unambiguousReviewMarks = [] }
            return
        }
        let result = ReviewMarkStyle.resolveAndFilter(comments, in: exportText)
        shownComments = result.shown
        unambiguousReviewMarks = result.unambiguous
    }

    func applyInitialVaultSeed(notes initialNotes: [NoteSummary], tags initialTags: [TagSummary]) {
        if let warm = linkIndexStore?.current {
            linkIndex = warm
            vaultNotesLoaded = true
            vaultTagsLoaded = true
            return
        }
        if !initialNotes.isEmpty, !initialTags.isEmpty {
            linkIndex = VaultLinkIndex.build(notes: initialNotes, tags: initialTags)
            vaultNotesLoaded = true
            vaultTagsLoaded = true
        } else if !initialNotes.isEmpty {
            applyVaultNotes(initialNotes)
            vaultNotesLoaded = true
        } else if !initialTags.isEmpty {
            applyVaultTags(initialTags)
            vaultTagsLoaded = true
        }
    }

    func applyVaultNotes(_ notes: [NoteSummary]) {
        linkIndex = linkIndex.replacingNotes(notes)
    }

    func applyVaultTags(_ tags: [TagSummary]) {
        linkIndex = linkIndex.replacingTags(tags)
    }

    func refreshVaultListsIfNeeded(force: Bool) async {
        if let linkIndexStore {
            guard force || !vaultNotesLoaded || !vaultTagsLoaded else { return }
            guard let fresh = await linkIndexStore.load(using: reader, force: force) else { return }
            linkIndex = fresh.index
            vaultNotesLoaded = fresh.notesLoaded
            vaultTagsLoaded = fresh.tagsLoaded
            return
        }
        if force || !vaultNotesLoaded {
            guard let notes = await readVaultNotes() else { return }
            applyVaultNotes(notes)
            vaultNotesLoaded = true
        }
        if force || !vaultTagsLoaded {
            if let tags = await readVaultTagSummaries() {
                applyVaultTags(tags)
                vaultTagsLoaded = true
            }
        }
    }
}
