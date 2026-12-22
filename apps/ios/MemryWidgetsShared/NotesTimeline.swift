import AppIntents
import Foundation
import WidgetKit

// #4928. The Notes widget's timeline: one entry now, then a stale entry seven
// days after the app wrote the file. A pure function of the snapshot and the
// date, so a test pins both. The kind, the intent's type name, its `source`
// parameter and the source id forms are stored by iOS for every placed widget
// and never change.

extension WidgetKind {
    static let notes = "memry.notes"
}

/// The Notes widget's configuration. `source` is a `NoteSource` id; an unset
/// or unknown value is Recent (see `QuickActionIntents.swift` for why
/// parameters are strings).
struct NotesConfigurationIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Notes"
    static let description = IntentDescription("Choose the notes to list.")

    @Parameter(title: "Source", optionsProvider: NoteSourceOptions())
    var source: String?

    var selection: NoteSource { NoteSource(source) }
}

/// What one entry draws: one source's list.
struct NotesPage: Equatable {
    /// What a row opens.
    enum Target: Equatable {
        case note(id: String)
        case journal(date: String)
        case task(id: String)
    }

    struct Row: Equatable, Identifiable {
        let id: String
        let target: Target
        /// Nil with the content switch off; empty for an untitled item.
        let title: String?
        let emoji: String?
        var iconColor: String?
        /// The note's folder name.
        let folder: String?
        let modifiedAt: Date?

        var symbol: String {
            switch target {
            case .note: BookmarkDisplay.symbol(for: "note")
            case .journal: BookmarkDisplay.symbol(for: "journal")
            case .task: BookmarkDisplay.symbol(for: "task")
            }
        }
    }

    /// Whether the file holds the source's list.
    enum Availability: Equatable {
        case listed
        /// A folder or tag chosen since the app last ran.
        case notLoaded
        /// A folder or tag the vault no longer holds.
        case gone
        /// A folder or tag with the content switch off: the file names none.
        case contentHidden
    }

    let source: NoteSource
    /// The folder's or tag's name; nil for Recent and Bookmarks, with the
    /// content switch off, and once it is gone.
    let name: String?
    /// The folder's emoji or `icon:<HugeIconsName>`.
    let emoji: String?
    var iconColor: String?
    let availability: Availability
    /// How many items the source holds.
    let count: Int
    /// The first items, in the page's order.
    let rows: [Row]
    let vaultId: String
    /// "Show Content in Widgets": off draws the count only.
    let showContent: Bool

    /// The header's title: the source's name, or what it is.
    var title: String { NotesWidgetCopy.title(source, name: name) }

    var isEmpty: Bool { count < 1 }

    /// What the page says in place of rows, if anything.
    var message: String? {
        switch availability {
        case .notLoaded: NotesWidgetCopy.notLoaded(source)
        case .gone: NotesWidgetCopy.gone(source)
        case .contentHidden: NotesWidgetCopy.contentHidden(source)
        case .listed: isEmpty ? NotesWidgetCopy.empty(source) : nil
        }
    }
}

struct NotesEntry: TimelineEntry {
    let date: Date
    let source: NoteSource
    let state: WidgetState<NotesPage>
}

enum NotesTimeline {
    static func timeline(
        _ source: NoteSource,
        file: SnapshotRead<NotesSnapshot>,
        meta: SnapshotRead<WidgetMeta>,
        now: Date
    ) -> Timeline<NotesEntry> {
        let first = entry(source, file: file, meta: meta, at: now)
        // Only a page turns stale later; the other states wait for the app.
        guard case .content = first.state, let staleAt = file.value?.staleAt else {
            return Timeline(entries: [first], policy: .never)
        }
        return Timeline(entries: [first, entry(source, file: file, meta: meta, at: staleAt)], policy: .never)
    }

    /// The entry for `date`.
    static func entry(
        _ source: NoteSource,
        file: SnapshotRead<NotesSnapshot>,
        meta: SnapshotRead<WidgetMeta>,
        at date: Date
    ) -> NotesEntry {
        let resolved = WidgetState<NotesSnapshot>.resolve(
            file,
            meta: meta,
            module: nil,
            at: date,
            // An empty list is content: it draws the page's empty copy and
            // still links into this vault.
            isEmpty: { _ in false }
        )
        let state: WidgetState<NotesPage>
        switch resolved {
        case let .content(file):
            state = .content(page(source, file: file, showContent: meta.value?.showContent ?? false))
        case .empty, .noSnapshot: state = .noSnapshot
        case .stale: state = .stale
        case let .moduleOff(module): state = .moduleOff(module)
        }
        return NotesEntry(date: date, source: source, state: state)
    }

    static func page(_ source: NoteSource, file: NotesSnapshot, showContent: Bool) -> NotesPage {
        func make(_ list: NotesSnapshot.List, _ availability: NotesPage.Availability, name: String? = nil,
                  emoji: String? = nil, iconColor: String? = nil) -> NotesPage {
            NotesPage(
                source: source, name: name, emoji: emoji, iconColor: iconColor, availability: availability,
                count: list.count, rows: list.ids.compactMap { noteRow($0, file) }, vaultId: file.vaultId,
                showContent: showContent
            )
        }
        switch source {
        case .recent:
            return make(file.recent, .listed)
        case .favorites:
            return NotesPage(
                source: source, name: nil, emoji: nil, availability: .listed, count: file.favoriteCount,
                rows: file.favorites.compactMap { favoriteRow($0, file) }, vaultId: file.vaultId,
                showContent: showContent
            )
        case let .folder(path), let .tag(path):
            guard showContent else { return make(.empty, .contentHidden) }
            if file.gone.contains(source.id) { return make(.empty, .gone) }
            guard let list = file.lists[source.id] else { return make(.empty, .notLoaded) }
            if case .folder = source {
                let folder = file.folders?.first { $0.path == path }
                return make(list, .listed, name: folder?.name, emoji: folder?.icon, iconColor: folder?.iconColor)
            }
            // The core names a tag by one of the spellings its notes use
            // (`Work`, `work`); the widget keeps the one it was set to.
            return make(list, .listed, name: path)
        }
    }

    private static func noteRow(_ id: String, _ file: NotesSnapshot) -> NotesPage.Row? {
        file.notes[id].map {
            NotesPage.Row(
                id: "note:\(id)", target: .note(id: id), title: $0.title, emoji: $0.emoji,
                iconColor: $0.iconColor, folder: $0.folder, modifiedAt: $0.modifiedAt
            )
        }
    }

    private static func favoriteRow(_ favorite: NotesSnapshot.Favorite, _ file: NotesSnapshot) -> NotesPage.Row? {
        switch favorite.kind {
        case .note:
            return noteRow(favorite.id, file)
        case .journal:
            guard let date = favorite.date else { return nil }
            return NotesPage.Row(
                id: "journal:\(favorite.id)", target: .journal(date: date), title: BookmarkDisplay.journalTitle(date),
                emoji: nil, folder: nil, modifiedAt: nil
            )
        case .task:
            return NotesPage.Row(
                id: "task:\(favorite.id)", target: .task(id: favorite.id), title: favorite.title, emoji: nil,
                folder: nil, modifiedAt: nil
            )
        }
    }
}
