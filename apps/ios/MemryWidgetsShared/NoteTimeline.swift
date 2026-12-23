import AppIntents
import Foundation
import WidgetKit

// #4929. The Note widget's timeline: one entry now, then a stale entry seven
// days after the app wrote the file. A pure function of `notes.json`, the
// chosen note id and the date. The kind, the intent's type name and its
// `find` and `note` parameters are stored by iOS for every placed widget and
// never change.

extension WidgetKind {
    static let note = "memry.note"
}

/// The Note widget's configuration. `note` is a note id, offered from the
/// last `notes.json` (see `QuickActionIntents.swift` for why parameters are
/// strings). No default: a new widget asks for a note. `find` (#6212) is
/// text the user types to narrow the `note` picker, which is a menu with no
/// search field on iOS 26.5; it never changes the tile, and a widget placed
/// before it existed reads it as nil.
struct NoteConfigurationIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Note"
    static let description = IntentDescription("Choose the note to show.")

    @Parameter(title: "Find")
    var find: String?

    @Parameter(title: "Note", optionsProvider: NoteChoiceOptions())
    var note: String?

    /// The chosen note's id; nil when none is chosen.
    var noteId: String? {
        guard let note, !note.isEmpty else { return nil }
        return note
    }
}

/// The edit sheet's `note` picker: the bookmarked notes, then the recently
/// changed ones, from the last `notes.json`, narrowed to the titles that
/// contain the typed `find`. With the content switch off the file has no
/// picker and the sheet offers nothing.
struct NoteChoiceOptions: DynamicOptionsProvider {
    var store = WidgetSnapshotStore.shared

    @IntentParameterDependency<NoteConfigurationIntent>(\.$find)
    var intent

    func results() async throws -> ItemCollection<String> {
        let file = store.readCatalog(NotesSnapshot.self, requiresContent: true).file
        return ItemCollection(sections: Self.sections(file, matching: intent?.find).map { section in
            ItemSection(
                .verbatim(section.title ?? ""),
                items: section.items.map { IntentItem($0.id, title: .verbatim($0.title)) }
            )
        })
    }

    /// The picker's sections, each keeping the items whose shown title
    /// contains `find` ignoring case and diacritics. A nil or blank `find`
    /// keeps every item. Dotless `ı` counts as `i`, which neither option
    /// folds, so Turkish `ışık` finds `IŞIK`.
    static func sections(_ file: NotesSnapshot?, matching find: String?) -> [NoteSourceOptions.Section] {
        guard let picker = file?.picker else { return [] }
        let fold = { (text: String) in text.replacingOccurrences(of: "ı", with: "i") }
        let query = fold(find?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "")
        let options: String.CompareOptions = [.caseInsensitive, .diacriticInsensitive]
        let items = { (choices: [NotesSnapshot.Choice]) in
            choices.map { NoteSourceOptions.Item(id: $0.id, title: NoteWidgetCopy.choiceTitle($0)) }.filter {
                query.isEmpty || fold($0.title).range(of: query, options: options) != nil
            }
        }
        return [
            NoteSourceOptions.Section(title: NotesWidgetCopy.bookmarks, items: items(picker.favorites)),
            NoteSourceOptions.Section(title: NotesWidgetCopy.recent, items: items(picker.recent))
        ].filter { !$0.items.isEmpty }
    }
}

/// What one entry draws: the chosen note, or why there is none.
struct NoteCard: Equatable {
    enum Status: Equatable {
        /// No note chosen yet.
        case unchosen
        /// A note chosen since the app last ran.
        case notLoaded
        case missing
        case notPulled
        case readable
    }

    let noteId: String?
    let status: Status
    /// Nil with the content switch off; empty for an untitled note.
    let title: String?
    let emoji: String?
    var iconColor: String?
    let folder: String?
    let modifiedAt: Date?
    let excerpt: String?
    let vaultId: String
    /// "Show Content in Widgets": off draws "Note" and no text of the note.
    let showContent: Bool

    /// What the card says in place of the note, if anything.
    var message: String? {
        switch status {
        case .unchosen: showContent ? NoteWidgetCopy.choose : NoteWidgetCopy.chooseHidden
        case .notLoaded: NoteWidgetCopy.notLoaded
        case .missing: NoteWidgetCopy.missing
        case .notPulled, .readable: nil
        }
    }

    /// The title line: the note's title, or "Note" with the content switch off.
    var heading: String {
        guard showContent else { return NoteWidgetCopy.hiddenTitle }
        guard let title, !title.isEmpty else { return NotesWidgetCopy.untitled }
        return title
    }

    /// The line under the title: the excerpt, or why there is none.
    var detail: String? {
        switch status {
        case .notPulled: JournalCopy.notOnThisPhone
        case .readable: showContent ? excerpt : nil
        case .unchosen, .notLoaded, .missing: nil
        }
    }

    /// The tile's one link: the note, or the Notes tab when there is none.
    var url: URL {
        switch status {
        case .notLoaded, .notPulled, .readable:
            if let noteId { return AppLink(destination: .note(id: noteId), vaultId: vaultId).url }
            return AppLink(destination: .notes, vaultId: vaultId).url
        case .unchosen, .missing:
            return AppLink(destination: .notes, vaultId: vaultId).url
        }
    }
}

struct NoteEntry: TimelineEntry {
    let date: Date
    let noteId: String?
    let state: WidgetState<NoteCard>
}

enum NoteTimeline {
    static func timeline(
        _ noteId: String?,
        file: SnapshotRead<NotesSnapshot>,
        meta: SnapshotRead<WidgetMeta>,
        now: Date
    ) -> Timeline<NoteEntry> {
        let first = entry(noteId, file: file, meta: meta, at: now)
        // Only a card turns stale later; the other states wait for the app.
        guard case .content = first.state, let staleAt = file.value?.staleAt else {
            return Timeline(entries: [first], policy: .never)
        }
        return Timeline(entries: [first, entry(noteId, file: file, meta: meta, at: staleAt)], policy: .never)
    }

    /// The entry for `date`.
    static func entry(
        _ noteId: String?,
        file: SnapshotRead<NotesSnapshot>,
        meta: SnapshotRead<WidgetMeta>,
        at date: Date
    ) -> NoteEntry {
        let resolved = WidgetState<NotesSnapshot>.resolve(
            file, meta: meta, module: nil, at: date, isEmpty: { _ in false }
        )
        let state: WidgetState<NoteCard>
        switch resolved {
        case let .content(file):
            state = .content(card(noteId, file: file, showContent: meta.value?.showContent ?? false))
        case .empty, .noSnapshot: state = .noSnapshot
        case .stale: state = .stale
        case let .moduleOff(module): state = .moduleOff(module)
        }
        return NoteEntry(date: date, noteId: noteId, state: state)
    }

    static func card(_ noteId: String?, file: NotesSnapshot, showContent: Bool) -> NoteCard {
        func make(_ status: NoteCard.Status, _ pinned: NotesSnapshot.Pinned? = nil) -> NoteCard {
            // With the switch off nothing the note says is drawn, whatever an
            // older file holds.
            NoteCard(
                noteId: noteId, status: status, title: showContent ? pinned?.title : nil,
                emoji: showContent ? pinned?.emoji : nil,
                iconColor: showContent ? pinned?.iconColor : nil,
                folder: showContent ? pinned?.folder : nil,
                modifiedAt: pinned?.modifiedAt, excerpt: showContent ? pinned?.excerpt : nil,
                vaultId: file.vaultId, showContent: showContent
            )
        }
        guard let noteId else { return make(.unchosen) }
        guard let pinned = file.pinned?[noteId] else { return make(.notLoaded) }
        switch pinned.state {
        case .readable: return make(.readable, pinned)
        case .notPulled: return make(.notPulled, pinned)
        case .missing: return make(.missing)
        }
    }
}
