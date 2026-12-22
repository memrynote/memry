import SwiftUI
import WidgetKit

// #4929. The Note widget's entry view, by family and state. The whole tile is
// one `widgetURL` carrying the vault: the note, or the Notes tab when there is
// none. A title, an emoji, an excerpt and a folder name are vault text:
// `privacySensitive()`, and VoiceOver reads "Note" in place of the title
// where a locked device redacts it.

struct NoteWidgetView: View {
    let family: WidgetFamily
    let entry: NoteEntry

    var body: some View {
        switch entry.state {
        case let .content(card):
            NoteCardView(family: family, card: card)
                // Past this size the title and excerpt crowd the tile out.
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .widgetURL(card.url)
                .containerBackground(for: .widget) { Tokens.Canvas.background.color }
        case .empty, .noSnapshot, .stale, .moduleOff:
            if let message = entry.state.message {
                WidgetMessageView(family: family, message: message)
            }
        }
    }
}

/// The note's icon and title, the excerpt in the space left, and on the
/// large tile its folder and modified date; or a message under the icon.
struct NoteCardView: View {
    let family: WidgetFamily
    let card: NoteCard
    @Environment(\.redactionReasons) private var redactions

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            if let message = card.message {
                NoteCardIcon(card: card)
                Spacer(minLength: 0)
                Text(message)
                    .font(Tokens.Typography.label.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .lineLimit(3)
                    .minimumScaleFactor(0.8)
            } else {
                // The small tile stacks the icon over the title; wider tiles
                // put it beside the title, which leaves the excerpt a line more.
                if family == .systemSmall {
                    NoteCardIcon(card: card)
                    heading
                } else {
                    HStack(alignment: .firstTextBaseline, spacing: Tokens.Space.small) {
                        NoteCardIcon(card: card)
                        heading
                    }
                }
                if let detail = card.detail {
                    Text(detail)
                        .font(Tokens.Typography.supporting.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                        .privacySensitive(card.status == .readable)
                        .accessibilityHidden(card.status == .readable && redactions.contains(.privacy))
                }
                Spacer(minLength: 0)
                if family == .systemLarge { footer }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var heading: some View {
        Text(card.heading)
            .font(Tokens.Typography.heading.font)
            .foregroundStyle(Tokens.Text.primary.color)
            .lineLimit(2)
            .privacySensitive(card.showContent)
            .accessibilityLabel(Self.headingLabel(card, redactions: redactions))
    }

    /// The folder and the modified date.
    @ViewBuilder private var footer: some View {
        HStack(spacing: Tokens.Space.small) {
            if let folder = card.folder {
                Label(folder, systemImage: "folder")
                    .lineLimit(1)
                    .privacySensitive()
                    .accessibilityHidden(redactions.contains(.privacy))
            }
            Spacer(minLength: Tokens.Space.tight)
            if let modifiedAt = card.modifiedAt {
                Text(modifiedAt, format: .dateTime.day().month(.abbreviated).year())
                    .lineLimit(1)
            }
        }
        .font(Tokens.Typography.caption.font)
        .foregroundStyle(Tokens.Text.secondary.color)
    }

    /// The title as VoiceOver reads it: "Note" where a locked device redacts
    /// the title, because a label is not redacted with the view it names.
    nonisolated static func headingLabel(_ card: NoteCard, redactions: RedactionReasons) -> String {
        redactions.contains(.privacy) ? NoteWidgetCopy.hiddenTitle : card.heading
    }
}

/// The note's emoji, or the Notes page's note glyph.
private struct NoteCardIcon: View {
    let card: NoteCard
    @Environment(\.redactionReasons) private var redactions

    var body: some View {
        Group {
            if !redactions.contains(.privacy), StoredIconKind.parse(card.emoji).isRenderable {
                StoredIconView(
                    value: card.emoji,
                    badge: true,
                    iconColor: card.iconColor,
                    badgeSize: 24
                )
                .privacySensitive()
            } else {
                Image(systemName: BookmarkDisplay.symbol(for: "note"))
                    .foregroundStyle(Tokens.Text.tint.color)
                    .widgetAccentable()
            }
        }
        .font(Tokens.Typography.heading.font)
        .accessibilityHidden(true)
    }
}
