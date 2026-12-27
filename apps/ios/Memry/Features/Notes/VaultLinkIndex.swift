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
    private var inFlight: (revision: Int, task: Task<VaultLinkIndex?, Never>)?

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
        if let existing = current, existing.notes == notes, existing.tags == tags {
            return
        }
        revision += 1
        let targetRevision = revision
        inFlight?.task.cancel()
        let task = Task<VaultLinkIndex?, Never> { [weak self] in
            let built = await Task.detached(priority: .userInitiated) {
                VaultLinkIndex.build(notes: notes, tags: tags)
            }.value
            guard !Task.isCancelled, let self, self.revision == targetRevision else { return nil }
            self.current = built
            if self.inFlight?.revision == targetRevision { self.inFlight = nil }
            return built
        }
        inFlight = (targetRevision, task)
    }

    /// Returns the warm index in O(1), coalesces onto an in-flight build/fetch,
    /// or fetches once via `reader` and indexes off `@MainActor`.
    func load(using reader: any NotesReading, force: Bool) async -> VaultLinkIndex? {
        let fallback = current
        if force {
            invalidate()
        } else {
            if let current { return current }
            if let existing = inFlight, existing.revision == revision {
                return await existing.task.value
            }
        }
        let targetRevision = revision
        let task = Task<VaultLinkIndex?, Never> { [weak self] in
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
            guard !Task.isCancelled else { return nil }

            let tags: [TagSummary]?
            do {
                tags = try await reader.tags()
            } catch {
                if Task.isCancelled { return nil }
                Log.storage.error("the vault's tag colours could not be read")
                tags = nil
            }
            guard !Task.isCancelled else { return nil }

            let built = await Task.detached(priority: .userInitiated) {
                if let tags {
                    return VaultLinkIndex.build(notes: notes, tags: tags)
                }
                if let fallback {
                    return fallback.replacingNotes(notes)
                }
                return VaultLinkIndex.build(notes: notes, tags: [])
            }.value
            guard !Task.isCancelled, let self else { return built }
            if self.revision == targetRevision {
                if notesOk, tags != nil {
                    self.current = built
                }
                if self.inFlight?.revision == targetRevision { self.inFlight = nil }
            }
            return built
        }
        inFlight = (targetRevision, task)
        return await task.value
    }
}
