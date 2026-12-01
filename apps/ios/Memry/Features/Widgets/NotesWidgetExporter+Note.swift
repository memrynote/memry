import Foundation
import MemryCore

// #4929. The Note widget's part of `notes.json`. The picker is the bookmarked
// notes, then the 200 notes the Notes page lists first that are not
// bookmarked. A pinned note is read only for a placed Note widget, last in the
// run, because a body read replays the note's CRDT: a file note is a file
// first (it has no body), then a body that throws or is not on this device is
// `notPulled`, and no note at all is `missing`. The excerpt is the core's
// `journalPreview(text:)`, the most of a note's text that leaves the vault.

extension NotesWidgetExporter {
    /// The edit sheet's notes. Written with the content switch on only.
    static func picker(
        recent: [NoteSummary], favorites: [NotesSnapshot.Favorite], byId: [String: NoteSummary]
    ) -> NotesSnapshot.Picker {
        let bookmarked = favorites.filter { $0.kind == .note }.compactMap { byId[$0.id] }
        let bookmarkedIds = Set(bookmarked.map(\.id))
        let choice = { (note: NoteSummary) in
            NotesSnapshot.Choice(id: note.id, title: note.title, emoji: ProjectIconValue.emoji(note.emoji))
        }
        return NotesSnapshot.Picker(
            favorites: bookmarked.map(choice),
            recent: recent.prefix(NotesSnapshot.pickerRecentLimit).filter { !bookmarkedIds.contains($0.id) }.map(choice)
        )
    }

    /// One entry per pinned note; with the content switch off, each holds its
    /// state and date alone.
    static func pinned(
        _ ids: Set<String>, reader: Notes, byId: [String: NoteSummary], folderNames: [String: String],
        showContent: Bool
    ) -> [String: NotesSnapshot.Pinned] {
        var pinned: [String: NotesSnapshot.Pinned] = [:]
        for id in ids.sorted() {
            var entry = read(id, reader: reader, live: byId[id])
            entry.folder = entry.folder.flatMap { folderNames[$0] }
            if !showContent { (entry.title, entry.emoji, entry.folder, entry.excerpt) = (nil, nil, nil, nil) }
            pinned[id] = entry
        }
        return pinned
    }

    /// The note's entry, its `folder` still a path.
    private static func read(_ id: String, reader: Notes, live: NoteSummary?) -> NotesSnapshot.Pinned {
        func entry(
            _ state: NotesSnapshot.PinState, _ note: NoteSummary?, excerpt: String? = nil
        ) -> NotesSnapshot.Pinned {
            NotesSnapshot.Pinned(
                state: state, title: note?.title, emoji: ProjectIconValue.emoji(note?.emoji), folder: note?.folderPath,
                modifiedAt: note?.modifiedAt.map { Date(timeIntervalSince1970: TimeInterval($0) / 1000) },
                excerpt: excerpt
            )
        }
        do {
            if let live, try reader.file(id: id) != nil { return entry(.readable, live) }
            guard let detail = try reader.read(id: id) else { return entry(.missing, nil) }
            switch NoteBodyPreview.of(detail.body) {
            case let .text(text):
                let excerpt = journalPreview(text: text)
                return entry(.readable, detail.summary, excerpt: excerpt.isEmpty ? nil : excerpt)
            case .empty: return entry(.readable, detail.summary)
            case .notPulled: return entry(.notPulled, detail.summary)
            }
        } catch {
            // A note that exists and will not read is never drawn as gone.
            Log.storage.error("a pinned note did not read", .code(ErrorMapping.userFacing(error).code))
            return entry(.notPulled, live)
        }
    }
}
