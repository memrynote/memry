import Foundation
import MemryCore

// #4929. The Note widget's part of `notes.json`. The picker is the bookmarked
// notes, then the 200 notes the Notes page lists first that are not
// bookmarked. A pinned note is read only for a placed Note widget, last in the
// run, because a body read replays the note's CRDT: a file note is a file
// first (it has no body), then a body that throws or is not on this device is
// `notPulled`, and no note at all is `missing`. The excerpt is the core's
// `journalPreview(text:)` of the first 1,000 characters, the most of a note's
// text that leaves the vault, and is not made with the content switch off.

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
        _ ids: Set<String>, known: Set<String>, reader: Notes, byId: [String: NoteSummary], folderNames: [String: String],
        showContent: Bool
    ) -> [String: NotesSnapshot.Pinned] {
        var pinned: [String: NotesSnapshot.Pinned] = [:]
        for id in ids.sorted() {
            guard let live = byId[id] else {
                if known.contains(id) { pinned[id] = NotesSnapshot.Pinned(state: .missing) }
                continue
            }
            var entry = read(id, reader: reader, live: live, showContent: showContent)
            entry.folder = entry.folder.flatMap { folderNames[$0] }
            if !showContent {
                (entry.title, entry.emoji, entry.iconColor, entry.folder, entry.excerpt) = (nil, nil, nil, nil, nil)
            }
            pinned[id] = entry
        }
        return pinned
    }

    /// The note's entry, its `folder` still a path.
    private static func read(
        _ id: String, reader: Notes, live: NoteSummary, showContent: Bool
    ) -> NotesSnapshot.Pinned {
        func entry(
            _ state: NotesSnapshot.PinState, _ note: NoteSummary?, excerpt: String? = nil
        ) -> NotesSnapshot.Pinned {
            NotesSnapshot.Pinned(
                state: state, title: note?.title, emoji: Self.widgetIcon(note?.emoji),
                iconColor: note?.iconColor, folder: note?.folderPath,
                modifiedAt: note?.modifiedAt.map { Date(timeIntervalSince1970: TimeInterval($0) / 1000) },
                excerpt: excerpt
            )
        }
        do {
            if try reader.file(id: id) != nil { return entry(.readable, live) }
            guard let detail = try reader.read(id: id) else { return entry(.missing, nil) }
            switch NoteBodyPreview.of(detail.body) {
            case let .text(text):
                return entry(.readable, detail.summary, excerpt: showContent ? excerpt(of: text) : nil)
            case .empty: return entry(.readable, detail.summary)
            case .notPulled: return entry(.notPulled, detail.summary)
            }
        } catch {
            // A note that exists and will not read is never drawn as gone.
            Log.storage.error("a pinned note did not read", .code(ErrorMapping.userFacing(error).code))
            return entry(.notPulled, live)
        }
    }

    /// The core's preview of the text's first 1,000 characters, which ends on
    /// a whole character. The core's preview scans the text once per `[` with
    /// no `]` after it (#6211), and it keeps 100 UTF-16 units of the cleaned
    /// text, which 1,000 characters of prose hold many times over.
    static func excerpt(of text: String) -> String? {
        let source = text.prefix(1_000)
        let preview = journalPreview(text: String(source))
        // The core cuts at exactly 100 units when no word ends in the last
        // 30, splitting a surrogate pair (U+FFFD) or a character's scalars.
        guard preview.hasSuffix("..."), preview.utf16.count == 103 else { return preview.isEmpty ? nil : preview }
        var kept = String(preview.dropLast(3))
        if kept.unicodeScalars.last == "\u{FFFD}" { kept.unicodeScalars.removeLast() }
        if endsMidCharacter(kept, in: source) { kept.removeLast() }
        return kept + "..."
    }

    /// Whether the last character of `kept` is only the start of a character
    /// of `source`, such as the man of a family emoji: the last word of `kept`
    /// is found in `source` scalar by scalar, and ends inside a character.
    private static func endsMidCharacter(_ kept: String, in source: Substring) -> Bool {
        let word = Array((kept.split(separator: " ").last ?? "").suffix(8).unicodeScalars)
        let scalars = Array(source.unicodeScalars)
        guard !word.isEmpty, word.count <= scalars.count else { return false }
        var starts: Set<Int> = [scalars.count]
        var offset = 0
        for character in source {
            starts.insert(offset)
            offset += character.unicodeScalars.count
        }
        return (0 ... scalars.count - word.count).contains { start in
            scalars[start ..< start + word.count].elementsEqual(word) && !starts.contains(start + word.count)
        }
    }
}
