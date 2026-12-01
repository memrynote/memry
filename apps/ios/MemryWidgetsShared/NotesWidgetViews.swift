import SwiftUI
import WidgetKit

// #4928. The Notes widget's entry view, by family and state. Each view takes
// its family as a parameter, because `widgetFamily` has no public setter. The
// small widget opens the Notes tab with one `widgetURL`; from medium up each
// row opens its item, the header the Notes tab, and "+" a new note. Every link
// carries the vault. With the content switch off the widget counts the
// source's notes and lists none.

struct NotesWidgetView: View {
    let family: WidgetFamily
    let entry: NotesEntry

    var body: some View {
        switch entry.state {
        case let .content(page):
            content(page)
                // Past this size a row's title and age no longer share a line.
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .widgetURL(Self.notesURL(page.vaultId))
                .containerBackground(for: .widget) { Tokens.Canvas.background.color }
        case .empty, .noSnapshot, .stale, .moduleOff:
            if let message = entry.state.message {
                WidgetMessageView(family: family, message: message)
            }
        }
    }

    static func notesURL(_ vaultId: String) -> URL {
        AppLink(destination: .notes, vaultId: vaultId).url
    }

    @ViewBuilder private func content(_ page: NotesPage) -> some View {
        switch family {
        case .systemSmall: NotesSmallView(page: page)
        case .systemMedium: NotesWidgetListView(page: page, limit: 4, showsFolder: false)
        default: NotesWidgetListView(page: page, limit: 9, showsFolder: true)
        }
    }
}

extension NotesPage {
    /// What VoiceOver reads after the title: the message, or the count.
    var summary: String { message ?? NotesWidgetCopy.count(count, source) }
}

/// The page's message, or with the content switch off the count large.
private struct NotesBodyView: View {
    let page: NotesPage

    var body: some View {
        if let message = page.message {
            Text(message)
                .font(Tokens.Typography.label.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                .lineLimit(3)
                .minimumScaleFactor(0.8)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        } else {
            VStack(alignment: .leading, spacing: 0) {
                Spacer(minLength: 0)
                Text(page.count, format: .number)
                    .font(Tokens.Typography.screenTitle.font)
                    .foregroundStyle(Tokens.Text.primary.color)
                    .monospacedDigit()
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                    .widgetAccentable()
                Text(NotesWidgetCopy.unit(page.count, page.source))
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
        }
    }
}

/// The title, then three rows or the body. One link: the Notes tab.
private struct NotesSmallView: View {
    let page: NotesPage
    @Environment(\.redactionReasons) private var redactions

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            NotesWidgetTitle(page: page)
            if page.showContent, page.message == nil {
                NotesWidgetRowStack(page: page, limit: 3, links: false)
            } else {
                NotesBodyView(page: page)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(NotesWidgetTitle.accessibilityLabel(page, redactions: redactions))
        .accessibilityValue(value)
    }

    /// The count or message, then the rows as their links read them.
    private var value: String {
        guard page.showContent, page.message == nil else { return page.summary }
        let rows = page.rows.prefix(3).map { NotesWidgetRow.accessibilityLabel($0, redactions: redactions) }
        return ([page.summary] + rows).joined(separator: ", ")
    }
}

/// A header with "+", then the rows or the body.
private struct NotesWidgetListView: View {
    let page: NotesPage
    let limit: Int
    let showsFolder: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            HStack(spacing: Tokens.Space.small) {
                NotesWidgetNotesLink(page: page) {
                    NotesWidgetTitle(page: page).frame(maxWidth: .infinity, alignment: .leading)
                }
                NotesWidgetNewNoteLink(vaultId: page.vaultId)
            }
            if page.showContent, page.message == nil {
                NotesWidgetRowStack(
                    page: page, limit: limit, showsAge: true, showsFolder: showsFolder,
                    spacing: showsFolder ? Tokens.Space.medium : Tokens.Space.small
                )
            } else {
                NotesBodyView(page: page)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}
