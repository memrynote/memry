import SwiftUI
import WidgetKit

// #4930. The Inbox widget's row, its stack of row links and its header links.
// The title is vault text: `privacySensitive()`, so a locked device redacts
// it, and VoiceOver does not read it there either. With the content switch
// off a row names its type instead. Type colours come from `Tokens.Inbox`.

/// One capture: its type symbol in the type's colour, the title on one line
/// and, at the trailing edge, how long ago it was captured.
struct InboxWidgetRow: View {
    let row: InboxPage.Row
    let showContent: Bool
    var showsAge = true
    var titleLines = 1
    /// One lane for every type's symbol, so titles line up.
    @ScaledMetric(relativeTo: .caption) private var lane: CGFloat = 16

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Tokens.Space.small) {
            Image(systemName: InboxTypeGlyph.symbol(row.item.type))
                .font(Tokens.Typography.caption.font.weight(.semibold))
                .foregroundStyle(Tokens.Inbox.type(row.item.type).color)
                .frame(width: lane)
                .accessibilityHidden(true)
            title
            if showsAge {
                Spacer(minLength: Tokens.Space.tight)
                // Counts on by itself, so the one entry never shows a stale age.
                Text(
                    .currentDate,
                    format: .offset(
                        to: row.item.createdAt,
                        allowedFields: [.year, .month, .day, .hour, .minute],
                        maxFieldCount: 1,
                        sign: .never
                    )
                )
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                .monospacedDigit()
                .lineLimit(1)
                .layoutPriority(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var title: some View {
        if showContent, let title = row.item.title {
            Text(title)
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.primary.color)
                .lineLimit(titleLines)
                .privacySensitive()
        } else {
            Text(InboxCopy.typeName(row.item.type))
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                .lineLimit(1)
        }
    }

    /// The row as VoiceOver reads it: the type, then the title, except where a
    /// locked device redacts it or the content switch hides it, because a
    /// label is not redacted with the view it names.
    static func accessibilityLabel(_ row: InboxPage.Row, showContent: Bool, redactions: RedactionReasons) -> String {
        guard showContent, !redactions.contains(.privacy), let title = row.item.title else {
            return InboxCopy.typeName(row.item.type)
        }
        return InboxCopy.itemAccessibility(type: row.item.type, title: title)
    }
}

/// The newest captures that fit, each a link to its capture: the most rows
/// whose height fits, never smaller text.
struct InboxWidgetRowStack: View {
    let page: InboxPage
    let limit: Int
    var spacing = Tokens.Space.small
    /// The capture time at the trailing edge (the large widget).
    var showsAge = false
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
                Link(destination: AppLink(destination: .inboxItem(id: row.id), vaultId: page.vaultId).url) {
                    InboxWidgetRow(row: row, showContent: page.showContent, showsAge: showsAge)
                }
                // The link is the element, so VoiceOver and SpringBoard read
                // the row as a link.
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(
                    InboxWidgetRow.accessibilityLabel(row, showContent: page.showContent, redactions: redactions)
                )
                .accessibilityAddTraits(.isLink)
            }
        }
    }
}

/// A link to the Inbox around `label`, read as the Inbox and its count.
struct InboxWidgetInboxLink<Label: View>: View {
    let page: InboxPage
    @ViewBuilder let label: Label

    var body: some View {
        Link(destination: InboxWidgetView.inboxURL(page.vaultId)) { label }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(page.title)
            .accessibilityValue(page.isEmpty ? InboxCopy.zeroTitle : InboxCopy.toProcess(page.waiting))
            .accessibilityAddTraits(.isLink)
    }
}

/// "+": Quick Capture with Inbox chosen.
struct InboxWidgetCaptureLink: View {
    let vaultId: String

    var body: some View {
        Link(destination: AppLink(destination: .capture(kind: .inbox), vaultId: vaultId).url) {
            Image(systemName: "plus")
                .font(Tokens.Typography.label.font.weight(.semibold))
                .foregroundStyle(Tokens.Text.tint.color)
                .widgetAccentable()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(QuickActionCopy.capture)
        .accessibilityAddTraits(.isLink)
    }
}
