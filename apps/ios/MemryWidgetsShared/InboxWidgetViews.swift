import SwiftUI
import WidgetKit

// #4930. The Inbox widget's entry view, by family and state. Each view takes
// its family as a parameter, because `widgetFamily` has no public setter.
// Small and the Lock Screen families open the Inbox with one `widgetURL`;
// from medium up each row opens its capture, the header the Inbox, and "+"
// Quick Capture with Inbox chosen. Every link carries the vault.

struct InboxWidgetView: View {
    let family: WidgetFamily
    let entry: InboxEntry

    var body: some View {
        switch entry.state {
        case let .content(page):
            content(page)
                // Past this size a row's title and age no longer share a line.
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .widgetURL(Self.inboxURL(page.vaultId))
                .containerBackground(for: .widget) { background }
        case .empty, .noSnapshot, .stale, .moduleOff:
            if let message = entry.state.message {
                WidgetMessageView(family: family, message: message)
            }
        }
    }

    static func inboxURL(_ vaultId: String) -> URL {
        AppLink(destination: .inbox, vaultId: vaultId).url
    }

    @ViewBuilder private func content(_ page: InboxPage) -> some View {
        switch family {
        case .accessoryInline:
            Text(page.isEmpty ? InboxCopy.zeroTitle : InboxCopy.toProcess(page.waiting))
        case .accessoryCircular:
            InboxCircularView(page: page)
        case .systemSmall:
            InboxSmallView(page: page)
        case .systemMedium:
            InboxMediumView(page: page)
        default:
            InboxLargeView(page: page)
        }
    }

    private var background: some View {
        WidgetFamilies.isAccessory(family) ? Color.clear : Tokens.Canvas.background.color
    }
}

/// The count large, what it counts under it, or "Inbox Zero".
private struct InboxCountView: View {
    let page: InboxPage

    var body: some View {
        if page.isEmpty {
            Text(InboxCopy.zeroTitle)
                .font(Tokens.Typography.heading.font)
                .foregroundStyle(Tokens.Text.primary.color)
                .lineLimit(2)
                .minimumScaleFactor(0.8)
        } else {
            VStack(alignment: .leading, spacing: 0) {
                Text(page.waiting, format: .number)
                    .font(Tokens.Typography.screenTitle.font)
                    .foregroundStyle(Tokens.Text.primary.color)
                    .monospacedDigit()
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                    .widgetAccentable()
                Text(InboxWidgetCopy.toProcess)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .lineLimit(1)
            }
        }
    }
}

/// The header's symbol and title, without a count.
private struct InboxTitleView: View {
    let page: InboxPage

    var body: some View {
        HStack(spacing: Tokens.Space.tight) {
            Image(systemName: page.filter.itemType.map(InboxTypeGlyph.symbol) ?? WidgetModule.inbox.symbol)
                .foregroundStyle(Tokens.Text.tint.color)
                .widgetAccentable()
                .accessibilityHidden(true)
            Text(page.title)
                .foregroundStyle(Tokens.Text.primary.color)
                .lineLimit(1)
        }
        .font(Tokens.Typography.label.font)
    }
}

/// The title, the count large and the newest capture. One link: the Inbox.
private struct InboxSmallView: View {
    let page: InboxPage
    @Environment(\.redactionReasons) private var redactions

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.tight) {
            InboxTitleView(page: page)
            Spacer(minLength: 0)
            InboxCountView(page: page)
            if let newest = page.rows.first, !page.isEmpty {
                InboxWidgetRow(row: newest, showContent: page.showContent, showsAge: false, titleLines: 2)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(page.title)
        .accessibilityValue(value)
    }

    /// The count, then the newest capture as its row reads it.
    private var value: String {
        let count = page.isEmpty ? InboxCopy.zeroTitle : InboxCopy.toProcess(page.waiting)
        guard let newest = page.rows.first, !page.isEmpty else { return count }
        let row = InboxWidgetRow.accessibilityLabel(newest, showContent: page.showContent, redactions: redactions)
        return "\(count), \(row)"
    }
}

/// The title and count on the leading side with "+", three captures on the
/// trailing side.
private struct InboxMediumView: View {
    let page: InboxPage

    var body: some View {
        HStack(alignment: .top, spacing: Tokens.Space.inset) {
            VStack(alignment: .leading, spacing: Tokens.Space.small) {
                InboxWidgetInboxLink(page: page) {
                    VStack(alignment: .leading, spacing: Tokens.Space.small) {
                        InboxTitleView(page: page)
                        Spacer(minLength: 0)
                        InboxCountView(page: page)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                }
                InboxWidgetCaptureLink(vaultId: page.vaultId)
            }
            .frame(maxWidth: 96, maxHeight: .infinity, alignment: .topLeading)
            if page.isEmpty {
                Spacer(minLength: 0)
            } else {
                InboxWidgetRowStack(page: page, limit: 3, spacing: Tokens.Space.medium)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// A header with the count and "+", then the newest captures.
private struct InboxLargeView: View {
    let page: InboxPage

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            HStack(spacing: Tokens.Space.small) {
                InboxWidgetInboxLink(page: page) {
                    WidgetHeader(module: .inbox, title: page.title, count: page.waiting)
                }
                InboxWidgetCaptureLink(vaultId: page.vaultId)
            }
            if page.isEmpty {
                Spacer(minLength: 0)
                InboxCountView(page: page)
                Spacer(minLength: 0)
            } else {
                InboxWidgetRowStack(page: page, limit: 8, spacing: Tokens.Space.medium, showsAge: true)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// The count over the inbox symbol, or over the type's symbol with a type
/// chosen.
private struct InboxCircularView: View {
    let page: InboxPage

    var body: some View {
        ZStack {
            AccessoryWidgetBackground()
            VStack(spacing: 0) {
                Text(page.waiting, format: .number)
                    .font(Tokens.Typography.heading.font)
                    .monospacedDigit()
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                Image(systemName: page.filter.itemType.map(InboxTypeGlyph.symbol) ?? WidgetModule.inbox.symbol)
                    .font(Tokens.Typography.caption.font)
                    .widgetAccentable()
            }
            .padding(Tokens.Space.tight)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(page.title)
        .accessibilityValue(page.isEmpty ? InboxCopy.zeroTitle : InboxCopy.toProcess(page.waiting))
    }
}
