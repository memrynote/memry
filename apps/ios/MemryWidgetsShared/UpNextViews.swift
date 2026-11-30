import SwiftUI
import WidgetKit

// #4925. The Up Next widget's entry view, by family and state. Each view takes
// its family as a parameter, because `widgetFamily` has no public setter.
// Small and the Lock Screen families open the next item with one
// `widgetURL`; from medium up each row opens its event on its day, and the
// header the Calendar. Every link carries the vault.

struct UpNextWidgetView: View {
    let family: WidgetFamily
    let entry: UpNextEntry

    var body: some View {
        switch entry.state {
        case let .content(page):
            content(page)
                // Past this size a row's title and time no longer share a line.
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .widgetURL(page.url(page.next))
                .containerBackground(for: .widget) { background }
        case .empty, .noSnapshot, .stale, .moduleOff:
            if let message = entry.state.message {
                WidgetMessageView(family: family, message: message)
            }
        }
    }

    @ViewBuilder private func content(_ page: UpNextPage) -> some View {
        switch family {
        case .accessoryInline:
            Text(page.next.map { UpNextCopy.inline($0.item) } ?? CalendarCopy.noEvents)
                .privacySensitive()
        case .accessoryRectangular:
            UpNextRectangularView(page: page)
        case .systemSmall:
            VStack(alignment: .leading, spacing: Tokens.Space.small) {
                WidgetHeader(module: .calendar, title: UpNextCopy.name)
                nextColumn(page)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        default:
            VStack(alignment: .leading, spacing: Tokens.Space.small) {
                header(page)
                if page.isEmpty {
                    Spacer(minLength: 0)
                    caption(CalendarCopy.noEvents)
                } else if family == .systemMedium {
                    HStack(alignment: .top, spacing: Tokens.Space.inset) {
                        nextColumn(page).frame(maxWidth: .infinity, alignment: .topLeading)
                        UpNextAgenda(
                            page: page, days: [restOfNextDay(page)], showsHeaders: false, isCompact: true,
                            emptyText: page.todayIsEmpty ? nil : UpNextCopy.nothingElse
                        )
                        .frame(maxWidth: .infinity, alignment: .topLeading)
                    }
                } else if family == .systemLarge, page.todayIsEmpty {
                    caption(UpNextCopy.noEventsToday)
                    UpNextAgenda(page: page, days: page.days)
                } else if family == .systemExtraLarge {
                    HStack(alignment: .top, spacing: Tokens.Space.inset) {
                        UpNextAgenda(
                            page: page, days: Array(page.days.prefix(1)), emptyText: UpNextCopy.noEventsToday
                        )
                        .frame(maxWidth: .infinity, alignment: .topLeading)
                        UpNextAgenda(page: page, days: Array(page.days.dropFirst()))
                            .frame(maxWidth: .infinity, alignment: .topLeading)
                    }
                } else {
                    UpNextAgenda(page: page, days: page.days)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }

    /// The next item, "No events today" over it when it is on a later day,
    /// and how many more today has.
    @ViewBuilder private func nextColumn(_ page: UpNextPage) -> some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            if let next = page.next {
                if page.todayIsEmpty { caption(UpNextCopy.noEventsToday) }
                if family == .systemSmall {
                    // The most of the block that fits the text size.
                    ViewThatFits(in: .vertical) {
                        UpNextBlock(row: next, page: page, titleLines: page.todayIsEmpty ? 1 : 2)
                        UpNextBlock(row: next, page: page, titleLines: 1)
                        UpNextBlock(row: next, page: page, titleLines: 1, showsRelative: false)
                    }
                } else {
                    NextLink(row: next, page: page)
                }
                Spacer(minLength: 0)
                if family == .systemSmall, !page.restOfToday.isEmpty {
                    caption(UpNextCopy.moreToday(page.restOfToday.count))
                }
            } else {
                Spacer(minLength: 0)
                caption(CalendarCopy.noEvents)
            }
        }
        .frame(maxHeight: .infinity, alignment: .topLeading)
    }

    /// Medium's trailing side: the rest of the next item's day.
    private func restOfNextDay(_ page: UpNextPage) -> UpNextDay {
        let day = page.next?.day ?? page.today
        let rows = page.days.first { $0.date == day }?.rows.filter { $0.key != page.next?.key } ?? []
        return UpNextDay(date: day, rows: rows)
    }

    /// The module's symbol and "Up Next", a link to the Calendar.
    private func header(_ page: UpNextPage) -> some View {
        Link(destination: page.url(nil)) {
            WidgetHeader(module: .calendar, title: UpNextCopy.name)
        }
        // The link is the element, so VoiceOver and SpringBoard read the
        // header as a link.
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(UpNextCopy.name)
        .accessibilityAddTraits(.isLink)
    }

    private func caption(_ text: String) -> some View {
        Text(text)
            .font(Tokens.Typography.caption.font)
            .foregroundStyle(Tokens.Text.secondary.color)
            .lineLimit(2)
    }

    private var background: some View {
        WidgetFamilies.isAccessory(family) ? Color.clear : Tokens.Canvas.background.color
    }
}

/// Medium's next item, a link to its event on its day.
private struct NextLink: View {
    let row: UpNextRow
    let page: UpNextPage
    @Environment(\.redactionReasons) private var redactions

    var body: some View {
        Link(destination: page.url(row)) {
            UpNextBlock(row: row, page: page, titleLines: page.todayIsEmpty ? 1 : 2)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(row.item.accessibilityTitle(redactions: redactions))
        .accessibilityValue(UpNextCopy.time(row.item))
        .accessibilityAddTraits(.isLink)
    }
}

/// Days of rows under their names, as many rows as fit at the text size;
/// each row a link to its event on its day.
struct UpNextAgenda: View {
    let page: UpNextPage
    let days: [UpNextDay]
    var showsHeaders = true
    var isCompact = false
    /// What an agenda with no row says; nil says nothing.
    var emptyText: String? = CalendarCopy.noEvents
    @Environment(\.redactionReasons) private var redactions

    /// Most rows any family draws.
    static let rowLimit = 12

    var body: some View {
        let total = min(days.reduce(0) { $0 + $1.rows.count }, Self.rowLimit)
        Group {
            if total == 0, let emptyText {
                Text(emptyText)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
            } else if total > 0 {
                ViewThatFits(in: .vertical) {
                    ForEach((1 ... total).reversed(), id: \.self) { count in
                        rows(count)
                    }
                }
            }
        }
        .frame(maxHeight: .infinity, alignment: .top)
    }

    private func rows(_ count: Int) -> some View {
        var left = count
        let shown: [UpNextDay] = days.compactMap { day in
            guard left > 0, !day.rows.isEmpty else { return nil }
            let rows = Array(day.rows.prefix(left))
            left -= rows.count
            return UpNextDay(date: day.date, rows: rows)
        }
        return VStack(alignment: .leading, spacing: Tokens.Space.tight) {
            ForEach(shown, id: \.date) { day in
                if showsHeaders {
                    CalendarWidgetDayHeader(title: UpNextCopy.day(day.date, today: page.today))
                }
                ForEach(day.rows, id: \.key) { row in
                    Link(destination: page.url(row)) {
                        CalendarWidgetRow(row: row, now: page.now, isCompact: isCompact)
                    }
                    // The link is the element, so VoiceOver and SpringBoard
                    // read the row as a link.
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(row.item.accessibilityTitle(redactions: redactions))
                    .accessibilityValue(UpNextCopy.time(row.item))
                    .accessibilityAddTraits(.isLink)
                }
            }
        }
    }
}

/// The Lock Screen rectangle: the next item's title and time.
private struct UpNextRectangularView: View {
    let page: UpNextPage

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let next = page.next {
                Text(next.item.displayTitle)
                    .font(Tokens.Typography.label.font.weight(.semibold))
                    .lineLimit(2)
                    .privacySensitive()
                Text(time(next))
                    .font(Tokens.Typography.caption.font)
                    .lineLimit(1)
            } else {
                Text(UpNextCopy.name).font(Tokens.Typography.label.font)
                Text(CalendarCopy.noEvents).font(Tokens.Typography.caption.font)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func time(_ row: UpNextRow) -> String {
        let time = UpNextCopy.time(row.item)
        return row.day == page.today ? time : "\(UpNextCopy.day(row.day, today: page.today)) · \(time)"
    }
}
