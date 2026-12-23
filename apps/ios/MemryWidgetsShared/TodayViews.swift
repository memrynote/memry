import SwiftUI
import WidgetKit

// #4931. The Today widget's entry view. The header names the day and sums it
// up; medium draws today's next events on the leading side and the Today
// list on the trailing side, large the two one over the other, extra large
// side by side, both with a footer of the Inbox count and the journal streak.
// Rows are the Up Next and Tasks widgets' rows. A part whose module is off is
// not drawn and the others take its space; a part whose file is missing or
// stale says "Open Memry to update" in its place. Every row, section header
// and footer part is a `Link` that carries the vault, and so are the caption
// of a part with no rows and the header (the Today list). Behind them a link
// fills each section (its page) and the tile (the Today list), so a tap in a
// gap opens the vault too. The widget sets no `widgetURL`: on a placed Month
// tile one opened after a row's link (#4926). The view takes its family as a
// parameter, because `widgetFamily` has no public setter.

struct TodayWidgetView: View {
    let family: WidgetFamily
    let entry: TodayEntry

    var body: some View {
        if let page = entry.page {
            if let modules = page.modulesOff(family) {
                WidgetMessageView(family: family, message: .modulesOff(modules))
            } else {
                content(page)
                    // Past this size a row's title and time no longer share a line.
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    .containerBackground(for: .widget) { Tokens.Canvas.background.color }
            }
        } else {
            WidgetMessageView(family: family, message: .openMemry)
        }
    }

    private func content(_ page: TodayPage) -> some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            TodayHeader(page: page, url: page.url(.tasks(.tab(.today))))
            switch family {
            case .systemMedium:
                sideBySide(page)
            case .systemExtraLarge:
                sideBySide(page)
                footer(page)
            default:
                stacked(page)
                footer(page)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background { TodayGapLink(url: page.url(.tasks(.tab(.today)))) }
    }

    @ViewBuilder private func sections(_ page: TodayPage) -> some View {
        if page.events.isOn {
            TodayEventsSection(
                part: page.events, url: page.url(.calendar(date: nil, event: nil)), limit: limits.events,
                isCompact: family == .systemMedium
            )
        }
        if page.tasks.isOn {
            TodayTasksSection(part: page.tasks, url: page.url(.tasks(.tab(.today))), limit: limits.tasks)
        }
    }

    /// Large: the sections one over the other, each an equal share of the
    /// height. A fixed height lets each section's `ViewThatFits` measure its
    /// candidates once; left flexible, the stack measures them at several
    /// heights per entry, and archiving the timeline outran the extension's
    /// watchdog on a placed tile.
    private func stacked(_ page: TodayPage) -> some View {
        let count = CGFloat([page.events.isOn, page.tasks.isOn].filter(\.self).count)
        return GeometryReader { proxy in
            let height = count > 0 ? (proxy.size.height - Tokens.Space.small * (count - 1)) / count : 0
            VStack(alignment: .leading, spacing: Tokens.Space.small) {
                sections(page).frame(height: max(height, 0), alignment: .top)
            }
        }
    }

    /// Medium and extra large: the sections side by side, each an equal
    /// share of the width, fixed for the same reason as `stacked`'s heights.
    /// Two flexible columns cost extra large ~1.9 s an entry, ~90 s for a
    /// crowded timeline (`TodayRenderBudgetTests`).
    private func sideBySide(_ page: TodayPage) -> some View {
        let count = CGFloat([page.events.isOn, page.tasks.isOn].filter(\.self).count)
        return GeometryReader { proxy in
            let width = count > 0 ? (proxy.size.width - Tokens.Space.inset * (count - 1)) / count : 0
            HStack(alignment: .top, spacing: Tokens.Space.inset) {
                sections(page).frame(width: max(width, 0), height: proxy.size.height, alignment: .topLeading)
            }
        }
    }

    @ViewBuilder private func footer(_ page: TodayPage) -> some View {
        if page.inbox.isOn || page.journal.isOn {
            TodayFooter(page: page)
        }
    }

    /// The most rows each section shows at the default text size; a larger
    /// text size shows fewer.
    private var limits: (events: Int, tasks: Int) {
        switch family {
        case .systemMedium: (2, 3)
        // Half the tile: no more fit at the default text size.
        case .systemLarge: (6, 6)
        default: (UpNextPage.rowLimit, TasksSnapshot.rowLimit)
        }
    }
}

/// The day's weekday and date over "3 tasks due today · 2 events", a link
/// to the Today list.
struct TodayHeader: View {
    let page: TodayPage
    let url: URL

    var body: some View {
        Link(destination: url) { lines }
            // The link is the element, so VoiceOver and SpringBoard read the
            // header as a link.
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(label)
            .accessibilityAddTraits(.isLink)
    }

    private var summary: String? { WidgetCopy.todaySummary(tasks: page.openTasks, events: page.eventsToday) }

    private var label: String { [TodayWidgetCopy.date(page.today), summary].compactMap(\.self).joined(separator: ", ") }

    private var lines: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(TodayWidgetCopy.date(page.today))
                .font(Tokens.Typography.label.font.weight(.semibold))
                .foregroundStyle(Tokens.Text.primary.color)
            if let summary {
                Text(summary)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .monospacedDigit()
            }
        }
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Today's events not over, in the day view's order, under "Calendar".
struct TodayEventsSection: View {
    let part: TodayPart<UpNextPage>
    let url: URL
    let limit: Int
    var isCompact = false

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.tight) {
            TodaySectionHeader(module: .calendar, url: url)
            switch part {
            case let .content(page):
                // Medium's two rows start with Up Next's next, as Up Next's
                // medium does; the others list the day in the day view's order.
                let rows = page.todayRows(limit: limit, nextFirst: isCompact)
                if rows.isEmpty {
                    TodayCaptionLink(text: UpNextCopy.noEventsToday, url: url)
                } else {
                    UpNextAgenda(
                        page: page, days: [UpNextDay(date: page.today, rows: rows, count: rows.count)],
                        showsHeaders: false, isCompact: isCompact, emptyText: nil
                    )
                }
            case .update, .off:
                TodayCaptionLink(text: WidgetCopy.update, url: url)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background { TodayGapLink(url: url) }
    }
}

/// The Today list's open rows under "Tasks", as the Tasks widget set to
/// Today lists them; its count alone with the content switch off.
struct TodayTasksSection: View {
    let part: TodayPart<TasksPage>
    let url: URL
    let limit: Int

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.tight) {
            TodaySectionHeader(module: .tasks, url: url)
            switch part {
            case let .content(page):
                if page.list.openCount == 0 {
                    TodayCaptionLink(text: page.noOpenTitle, url: url)
                } else if !page.showContent || page.rows.isEmpty {
                    TodayCaptionLink(text: TasksWidgetCopy.openCount(page.list.openCount), url: url)
                } else {
                    TaskWidgetRowStack(page: page, limit: limit)
                }
            case .update, .off:
                TodayCaptionLink(text: WidgetCopy.update, url: url)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background { TodayGapLink(url: url) }
    }
}

/// The Inbox count and the journal streak, each a link to its page.
struct TodayFooter: View {
    let page: TodayPage

    var body: some View {
        HStack(spacing: Tokens.Space.inset) {
            if page.inbox.isOn {
                part(
                    .inbox, symbol: WidgetModule.inbox.symbol,
                    text: page.inbox.value.map { InboxCopy.toProcess($0.waiting) }, url: page.url(.inbox)
                )
            }
            Spacer(minLength: 0)
            if page.journal.isOn {
                part(
                    .journal, symbol: JournalStreakLine.symbol,
                    text: page.journal.value.map { JournalCopy.streak($0.streak) }, url: page.url(.journalToday)
                )
            }
        }
    }

    /// `text` nil: the file is missing or stale.
    private func part(_ module: WidgetModule, symbol: String, text: String?, url: URL) -> some View {
        Link(destination: url) {
            HStack(spacing: Tokens.Space.tight) {
                Image(systemName: symbol)
                    .foregroundStyle(Tokens.Text.tint.color)
                    .widgetAccentable()
                Text(text ?? WidgetCopy.update)
                    .foregroundStyle(text == nil ? Tokens.Text.secondary.color : Tokens.Text.primary.color)
                    .monospacedDigit()
            }
            .font(Tokens.Typography.caption.font)
            .lineLimit(1)
            .minimumScaleFactor(0.8)
        }
        // The link is the element, so VoiceOver and SpringBoard read the
        // part as a link.
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(module.title), \(text ?? WidgetCopy.update)")
        .accessibilityAddTraits(.isLink)
    }
}

/// A section's symbol and module name, a link to its page.
struct TodaySectionHeader: View {
    let module: WidgetModule
    let url: URL

    var body: some View {
        Link(destination: url) {
            WidgetHeader(module: module)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(module.title)
        .accessibilityAddTraits(.isLink)
    }
}

/// What a section with no rows says, a link to the section's page.
struct TodayCaptionLink: View {
    let text: String
    let url: URL

    var body: some View {
        Link(destination: url) {
            Text(text)
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                .lineLimit(2)
                // A `Link` centres its lines otherwise.
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(text)
        .accessibilityAddTraits(.isLink)
    }
}

/// A link with nothing drawn, behind a section or the tile: a tap in a gap
/// opens `url`, and a row's link in front still takes its own taps.
struct TodayGapLink: View {
    let url: URL

    var body: some View {
        Link(destination: url) {
            Color.clear.contentShape(Rectangle())
        }
        .accessibilityHidden(true)
    }
}
