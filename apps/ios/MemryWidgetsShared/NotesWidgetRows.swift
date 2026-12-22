import SwiftUI
import WidgetKit

// #4928. The Notes widget's row, its stack of row links and its header. A
// title and a folder name are vault text: `privacySensitive()`, so a locked
// device redacts them, and VoiceOver does not read them there either. A row
// draws the item's emoji or the Notes page's glyph, as `NoteRowLabel` and
// `BookmarkRow` do.

/// One item: its emoji or glyph, the title on one line and, at the trailing
/// edge, the folder (large) and how long ago the note changed (medium up).
struct NotesWidgetRow: View {
    let row: NotesPage.Row
    var showsAge = false
    var showsFolder = false
    /// One lane for every emoji and glyph, so titles line up.
    @ScaledMetric(relativeTo: .caption) private var lane: CGFloat = 16
    @Environment(\.redactionReasons) private var redactions

    var body: some View {
        if showsFolder, let folder = row.folder {
            // The folder shows whole, beside the whole title, or not at all.
            ViewThatFits(in: .horizontal) {
                line(folder: folder)
                line(folder: nil)
            }
        } else {
            line(folder: nil)
        }
    }

    private func line(folder: String?) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Tokens.Space.small) {
            icon.frame(width: lane).accessibilityHidden(true)
            Text(Self.title(row))
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.primary.color)
                .lineLimit(1)
                .privacySensitive()
            Spacer(minLength: Tokens.Space.tight)
            if let folder {
                Text(folder)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .lineLimit(1)
                    .privacySensitive()
            }
            if showsAge, let modifiedAt = row.modifiedAt {
                // Counts on by itself, so the one entry never shows a stale
                // age. A date that counts on takes every width offered, and
                // the placed tile cannot size one (fixedSize drew it blank), so
                // it draws over the widest age the entry reaches.
                let age = Self.age(since: modifiedAt)
                Text(Self.widestAge(age, since: modifiedAt, now: .now))
                    .hidden()
                    .overlay(alignment: .trailing) {
                        Text(.currentDate, format: age).lineLimit(1)
                    }
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .monospacedDigit()
                    .lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    nonisolated static func age(since modifiedAt: Date) -> SystemFormatStyle.DateOffset {
        .offset(
            to: modifiedAt, allowedFields: [.year, .month, .day, .hour, .minute], maxFieldCount: 1, sign: .never
        )
    }

    /// The longest age the row draws from `now` until the file turns stale:
    /// the ends of that span, and the last value before each unit rolls over
    /// ("59 minutes", "23 hours", the last day before a month, the last
    /// month before a year).
    nonisolated static func widestAge(
        _ age: SystemFormatStyle.DateOffset, since modifiedAt: Date, now: Date
    ) -> AttributedString {
        let span = now ... now.addingTimeInterval(NotesSnapshot.lifetime)
        let calendar = Calendar.current
        let rollovers = [
            modifiedAt.addingTimeInterval(59 * 60),
            modifiedAt.addingTimeInterval(23 * 3600),
            calendar.date(byAdding: .month, value: 1, to: modifiedAt)?.addingTimeInterval(-86_400),
            calendar.date(byAdding: .year, value: 1, to: modifiedAt)?.addingTimeInterval(-86_400)
        ].compactMap { $0 }
        let ages = ([span.lowerBound, span.upperBound] + rollovers.filter(span.contains)).map(age.format)
        return ages.max { $0.characters.count < $1.characters.count } ?? age.format(now)
    }

    @ViewBuilder private var icon: some View {
        if !redactions.contains(.privacy), StoredIconKind.parse(row.emoji).isRenderable {
            StoredIconView(
                value: row.emoji,
                badge: true,
                iconColor: row.iconColor,
                badgeSize: lane
            )
            .privacySensitive()
        } else {
            Image(systemName: row.symbol)
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.tertiary.color)
        }
    }

    /// The title, or "Untitled".
    nonisolated static func title(_ row: NotesPage.Row) -> String {
        guard let title = row.title, !title.isEmpty else { return NotesWidgetCopy.untitled }
        return title
    }

    /// The row as VoiceOver reads it: the title, except where a locked device
    /// redacts it, because a label is not redacted with the view it names.
    nonisolated static func accessibilityLabel(_ row: NotesPage.Row, redactions: RedactionReasons) -> String {
        redactions.contains(.privacy) ? NotesWidgetCopy.kind(row.target) : title(row)
    }

    nonisolated static func url(_ row: NotesPage.Row, vaultId: String) -> URL {
        switch row.target {
        case let .note(id): AppLink(destination: .note(id: id), vaultId: vaultId).url
        case let .journal(date): AppLink(destination: .journalDay(date: date), vaultId: vaultId).url
        case let .task(id): AppLink(destination: .task(id: id), vaultId: vaultId).url
        }
    }
}

/// The first rows that fit, each a link to its item when `links` is set: the
/// most rows whose height fits, never smaller text.
struct NotesWidgetRowStack: View {
    let page: NotesPage
    let limit: Int
    var links = true
    var showsAge = false
    var showsFolder = false
    var spacing = Tokens.Space.small
    @Environment(\.redactionReasons) private var redactions

    var body: some View {
        ViewThatFits(in: .vertical) {
            ForEach((1 ... max(limit, 1)).reversed(), id: \.self) { count in
                rows(count)
            }
        }
        .frame(maxHeight: .infinity, alignment: .top)
    }

    private func rows(_ count: Int) -> some View {
        VStack(alignment: .leading, spacing: spacing) {
            ForEach(page.rows.prefix(count)) { row in
                let label = NotesWidgetRow(row: row, showsAge: showsAge, showsFolder: showsFolder)
                if links {
                    Link(destination: NotesWidgetRow.url(row, vaultId: page.vaultId)) { label }
                        // The link is the element, so VoiceOver and
                        // SpringBoard read the row as a link.
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(NotesWidgetRow.accessibilityLabel(row, redactions: redactions))
                        .accessibilityAddTraits(.isLink)
                } else {
                    label
                }
            }
        }
    }
}

/// The source's emoji or symbol and its title.
struct NotesWidgetTitle: View {
    let page: NotesPage
    @Environment(\.redactionReasons) private var redactions

    var body: some View {
        HStack(spacing: Tokens.Space.tight) {
            if !redactions.contains(.privacy), StoredIconKind.parse(page.emoji).isRenderable {
                StoredIconView(
                    value: page.emoji,
                    badge: true,
                    iconColor: page.iconColor,
                    badgeSize: 18
                )
                .privacySensitive()
                .accessibilityHidden(true)
            } else {
                Image(systemName: Self.symbol(page.source))
                    .foregroundStyle(Tokens.Text.tint.color)
                    .widgetAccentable()
                    .accessibilityHidden(true)
            }
            Text(page.title)
                .foregroundStyle(Tokens.Text.primary.color)
                .lineLimit(1)
                .privacySensitive(page.name != nil)
        }
        .font(Tokens.Typography.label.font)
    }

    nonisolated static func symbol(_ source: NoteSource) -> String {
        switch source {
        case .recent: "clock"
        case .favorites: "bookmark"
        case .folder: "folder"
        case .tag: "number"
        }
    }

    /// The title as VoiceOver reads it: a folder's or tag's name is vault
    /// text, so a locked device hears what the source is.
    nonisolated static func accessibilityLabel(_ page: NotesPage, redactions: RedactionReasons) -> String {
        guard page.name != nil, redactions.contains(.privacy) else { return page.title }
        return NotesWidgetCopy.title(page.source, name: nil)
    }
}

/// A link to the Notes tab around `label`.
struct NotesWidgetNotesLink<Label: View>: View {
    let page: NotesPage
    @ViewBuilder let label: Label
    @Environment(\.redactionReasons) private var redactions

    var body: some View {
        Link(destination: NotesWidgetView.notesURL(page.vaultId)) { label }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(NotesWidgetTitle.accessibilityLabel(page, redactions: redactions))
            .accessibilityValue(page.summary)
            .accessibilityAddTraits(.isLink)
    }
}

/// "+": a new note.
struct NotesWidgetNewNoteLink: View {
    let vaultId: String

    var body: some View {
        Link(destination: AppLink(destination: .newNote, vaultId: vaultId).url) {
            Image(systemName: "plus")
                .font(Tokens.Typography.label.font.weight(.semibold))
                .foregroundStyle(Tokens.Text.tint.color)
                .widgetAccentable()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(NotesWidgetCopy.newNote)
        .accessibilityAddTraits(.isLink)
    }
}
