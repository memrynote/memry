import Foundation
import MemryCore

/// Immutable, pre-indexed vault lookup tables shared across note pages and
/// journal day pages for a single opened vault.
///
/// Built in a single pass off `@MainActor` so opening a note or swiping
/// between journal days attaches one shared reference in O(1) instead of
/// rebuilding four 15k-entry structures on `@MainActor` per page.
final class VaultLinkIndex: Sendable {
    static let empty = VaultLinkIndex(
        notes: [],
        tags: [],
        titles: [],
        paths: [],
        noteIcons: [:],
        mentionIndex: [],
        tagColors: [:],
        tagNames: []
    )

    let notes: [NoteSummary]
    let tags: [TagSummary]
    let titles: Set<String>
    let paths: Set<String>
    let noteIcons: [String: String]
    let mentionIndex: [EditorSuggestions.IndexedTitle]
    let tagColors: [String: String]
    let tagNames: [String]

    init(
        notes: [NoteSummary],
        tags: [TagSummary],
        titles: Set<String>,
        paths: Set<String>,
        noteIcons: [String: String],
        mentionIndex: [EditorSuggestions.IndexedTitle],
        tagColors: [String: String],
        tagNames: [String]
    ) {
        self.notes = notes
        self.tags = tags
        self.titles = titles
        self.paths = paths
        self.noteIcons = noteIcons
        self.mentionIndex = mentionIndex
        self.tagColors = tagColors
        self.tagNames = tagNames
    }

    static func build(notes: [NoteSummary], tags: [TagSummary]) -> VaultLinkIndex {
        let notePart = buildNotes(notes)
        let tagPart = buildTags(tags)
        return VaultLinkIndex(
            notes: notes,
            tags: tags,
            titles: notePart.titles,
            paths: notePart.paths,
            noteIcons: notePart.noteIcons,
            mentionIndex: notePart.mentionIndex,
            tagColors: tagPart.colors,
            tagNames: tagPart.names
        )
    }

    func replacingNotes(_ notes: [NoteSummary]) -> VaultLinkIndex {
        let notePart = Self.buildNotes(notes)
        return VaultLinkIndex(
            notes: notes,
            tags: tags,
            titles: notePart.titles,
            paths: notePart.paths,
            noteIcons: notePart.noteIcons,
            mentionIndex: notePart.mentionIndex,
            tagColors: tagColors,
            tagNames: tagNames
        )
    }

    func replacingTags(_ tags: [TagSummary]) -> VaultLinkIndex {
        let tagPart = Self.buildTags(tags)
        return VaultLinkIndex(
            notes: notes,
            tags: tags,
            titles: titles,
            paths: paths,
            noteIcons: noteIcons,
            mentionIndex: mentionIndex,
            tagColors: tagPart.colors,
            tagNames: tagPart.names
        )
    }

    private struct NotesPart {
        let titles: Set<String>
        let paths: Set<String>
        let noteIcons: [String: String]
        let mentionIndex: [EditorSuggestions.IndexedTitle]
    }

    private static func buildNotes(_ notes: [NoteSummary]) -> NotesPart {
        var titles = Set<String>()
        titles.reserveCapacity(notes.count)
        var paths = Set<String>()
        paths.reserveCapacity(notes.count)
        var noteIcons: [String: String] = [:]
        var mentionIndex: [EditorSuggestions.IndexedTitle] = []
        mentionIndex.reserveCapacity(notes.count)

        for note in notes {
            let lowerTitle = note.title.lowercased()
            titles.insert(lowerTitle)
            paths.insert(pathKey(folderPath: note.folderPath, lowerTitle: lowerTitle))
            if let emoji = ProjectIconValue.emoji(note.emoji), noteIcons[lowerTitle] == nil {
                noteIcons[lowerTitle] = emoji
            }
            mentionIndex.append(EditorSuggestions.IndexedTitle(title: note.title, lower: lowerTitle))
        }
        return NotesPart(titles: titles, paths: paths, noteIcons: noteIcons, mentionIndex: mentionIndex)
    }

    private static func buildTags(_ tags: [TagSummary]) -> (colors: [String: String], names: [String]) {
        var colors: [String: String] = [:]
        colors.reserveCapacity(tags.count)
        for tag in tags {
            if let color = tag.color, !color.isEmpty {
                colors[tag.name.lowercased()] = color
            }
        }
        let names = tags.sorted { $0.noteCount > $1.noteCount }.map(\.name)
        return (colors, names)
    }

    /// Scalar-identical to `WikiTarget.pathKey(of:)` without per-note
    /// `CharacterSet` allocation or a second `.lowercased()` pass over title.
    static func pathKey(folderPath: String?, lowerTitle: String) -> String {
        guard let folderPath, !folderPath.isEmpty else { return lowerTitle }
        let scalars = folderPath.unicodeScalars
        var start = scalars.startIndex
        var end = scalars.endIndex
        while start < end, scalars[start] == "/" {
            start = scalars.index(after: start)
        }
        while end > start {
            let prev = scalars.index(before: end)
            if scalars[prev] == "/" {
                end = prev
            } else {
                break
            }
        }
        guard start < end else { return lowerTitle }
        return "\(folderPath[start..<end].lowercased())/\(lowerTitle)"
    }
}

struct VaultLinkLoadResult: Sendable {
    let index: VaultLinkIndex
    let notesLoaded: Bool
    let tagsLoaded: Bool
}

/// Vault-scoped shared store for one opened vault's `VaultLinkIndex`.
///
/// Never a process-global singleton: each opened vault owns its own instance
/// through `VaultSearchSession` / `VaultBrowseViewModel`, cleared on vault
/// switch or sign-out and invalidated on note/tag writes and sync passes.
@MainActor
final class VaultLinkIndexStore {
    let vaultId: String?
    private(set) var current: VaultLinkIndex?
    private(set) var revision = 0
    private var inFlight: (revision: Int, task: Task<VaultLinkLoadResult?, Never>)?

    init(vaultId: String? = nil) {
        self.vaultId = vaultId
    }

    func invalidate() {
        revision += 1
        current = nil
        inFlight?.task.cancel()
        inFlight = nil
    }

    func clear() {
        invalidate()
    }

    /// Builds and caches a `VaultLinkIndex` off `@MainActor` from notes and
    /// tags already read by `VaultBrowseViewModel`.
    func publish(notes: [NoteSummary], tags: [TagSummary]) {
        if inFlight == nil, let existing = current, existing.notes == notes, existing.tags == tags {
            return
        }
        revision += 1
        let targetRevision = revision
        inFlight?.task.cancel()
        let task = Task<VaultLinkLoadResult?, Never> { [weak self] in
            let built = await Self.buildDetached(notes: notes, tags: tags, fallback: nil)
            guard !Task.isCancelled, let self, self.revision == targetRevision else { return nil }
            let result = VaultLinkLoadResult(index: built, notesLoaded: true, tagsLoaded: true)
            self.current = built
            if self.inFlight?.revision == targetRevision { self.inFlight = nil }
            return result
        }
        inFlight = (targetRevision, task)
    }

    /// Returns the warm index in O(1), coalesces onto an in-flight build/fetch,
    /// or fetches once via `reader` and indexes off `@MainActor`. Retries
    /// automatically if an invalidation superseded an in-flight load.
    func load(using reader: any NotesReading, force: Bool) async -> VaultLinkLoadResult? {
        var mustForce = force
        while !Task.isCancelled {
            let fallback = current
            if mustForce {
                invalidate()
                mustForce = false
            } else if let current {
                return VaultLinkLoadResult(index: current, notesLoaded: true, tagsLoaded: true)
            }

            let startRevision = revision
            if let existing = inFlight, existing.revision == startRevision {
                if let result = await existing.task.value { return result }
                if revision != startRevision { continue }
                return nil
            }

            let task = makeLoadTask(reader: reader, targetRevision: startRevision, fallback: fallback)
            inFlight = (startRevision, task)
            if let result = await task.value { return result }
            if revision != startRevision { continue }
            return nil
        }
        return nil
    }

    private func makeLoadTask(
        reader: any NotesReading,
        targetRevision: Int,
        fallback: VaultLinkIndex?
    ) -> Task<VaultLinkLoadResult?, Never> {
        Task<VaultLinkLoadResult?, Never> { [weak self] in
            let notes: [NoteSummary]
            var notesOk = true
            do {
                notes = try await reader.list()
            } catch {
                if Task.isCancelled { return nil }
                Log.storage.error("the vault's notes could not be listed for linking")
                notes = []
                notesOk = false
            }
            guard !Task.isCancelled, let self, self.revision == targetRevision else { return nil }

            let tags: [TagSummary]?
            do {
                tags = try await reader.tags()
            } catch {
                if Task.isCancelled { return nil }
                Log.storage.error("the vault's tag colours could not be read")
                tags = nil
            }
            guard !Task.isCancelled, self.revision == targetRevision else { return nil }

            let built = await Self.buildDetached(notes: notes, tags: tags, fallback: fallback)
            guard !Task.isCancelled, self.revision == targetRevision else { return nil }

            let result = VaultLinkLoadResult(index: built, notesLoaded: notesOk, tagsLoaded: tags != nil)
            if notesOk, tags != nil {
                self.current = built
            }
            if self.inFlight?.revision == targetRevision { self.inFlight = nil }
            return result
        }
    }

    private static func buildDetached(
        notes: [NoteSummary],
        tags: [TagSummary]?,
        fallback: VaultLinkIndex?
    ) async -> VaultLinkIndex {
        let detached = Task.detached(priority: .userInitiated) {
            if let tags {
                return VaultLinkIndex.build(notes: notes, tags: tags)
            }
            if let fallback {
                return fallback.replacingNotes(notes)
            }
            return VaultLinkIndex.build(notes: notes, tags: [])
        }
        return await withTaskCancellationHandler {
            await detached.value
        } onCancel: {
            detached.cancel()
        }
    }
}
