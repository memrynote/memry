import SwiftUI
import WidgetKit

// #4926. The Month widget's entry view. Medium draws the grid on the leading
// side and today's agenda on the trailing side; large the month's title and
// the grid on top and the agenda below. The grid is the Calendar's month
// view in small: weekday initials, the days outside the month dimmed and
// the weekends a step less, today ringed, a dot under each day of the month
// with items, whatever their number. Each day opens the Calendar on that day and
// each agenda row its event. The widget sets no `widgetURL`: on a placed
// tile it opened after a day's link and moved the Calendar back to today.
// The view takes its family as a parameter, because `widgetFamily` has no
// public setter.

struct MonthWidgetView: View {
    let family: WidgetFamily
    let entry: MonthEntry

    var body: some View {
        switch entry.state {
        case let .content(page):
            content(page)
                // Past this size the title and an agenda row's title and time
                // no longer share a line.
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .containerBackground(for: .widget) { Tokens.Canvas.background.color }
        case .empty, .noSnapshot, .stale, .moduleOff:
            if let message = entry.state.message {
                WidgetMessageView(family: family, message: message)
            }
        }
    }

    @ViewBuilder private func content(_ page: MonthPage) -> some View {
        if family == .systemLarge {
            VStack(alignment: .leading, spacing: Tokens.Space.small) {
                Link(destination: page.url(page.today)) {
                    WidgetHeader(module: .calendar, title: MonthCopy.title(page.today))
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(MonthCopy.title(page.today))
                .accessibilityAddTraits(.isLink)
                MonthGrid(page: page)
                    .frame(height: 172)
                agenda(page)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        } else {
            HStack(alignment: .top, spacing: Tokens.Space.inset) {
                MonthGrid(page: page)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                agenda(page)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
        }
    }

    /// Today's rows under "Today", or "No events today".
    private func agenda(_ page: MonthPage) -> some View {
        UpNextAgenda(
            page: page.agenda, days: [page.todayAgenda], isCompact: family != .systemLarge,
            emptyText: UpNextCopy.noEventsToday
        )
    }
}

/// The month's weeks under the weekday initials, filling the space it gets.
struct MonthGrid: View {
    let page: MonthPage

    var body: some View {
        MonthGridLayout(grid: page.grid) { day, ring in
            MonthDayCell(page: page, day: day, ring: ring)
        }
    }
}

/// The weeks of a month grid (`CalendarDates.monthGrid`) under the weekday
/// initials, filling the space it gets; `cell` draws a day given the ring's
/// diameter its number fits in. The Month and Journal widgets share it.
struct MonthGridLayout<Cell: View>: View {
    let grid: [String]
    @ViewBuilder let cell: (String, CGFloat) -> Cell

    var body: some View {
        let weeks = CalendarDates.weeks(grid)
        // Past this size two digits no longer fit a day's column.
        GeometryReader { proxy in
            let header: CGFloat = 14
            let width = proxy.size.width / 7
            let height = (proxy.size.height - header) / CGFloat(max(weeks.count, 1))
            VStack(spacing: 0) {
                HStack(spacing: 0) {
                    ForEach(grid.prefix(7), id: \.self) { day in
                        Text(MonthCopy.initial(day))
                            .font(Tokens.Calendar.weekdayLetter.font)
                            .foregroundStyle(Tokens.Text.tertiary.color)
                            .frame(width: width, height: header)
                    }
                }
                .accessibilityHidden(true)
                ForEach(weeks, id: \.self) { week in
                    HStack(spacing: 0) {
                        ForEach(week, id: \.self) { day in
                            cell(day, min(width - 2, height - 6, 26))
                                .frame(width: width, height: height)
                        }
                    }
                }
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.large)
    }
}

/// One day: its number, ringed when it is today, a dot under it when the
/// Calendar shows items on it; a link to the Calendar on that day.
private struct MonthDayCell: View {
    let page: MonthPage
    let day: String
    /// The ring's diameter, which the number fits inside.
    let ring: CGFloat

    var body: some View {
        let isToday = day == page.today
        let inMonth = page.isInMonth(day)
        let count = inMonth ? page.marks[day] ?? 0 : 0
        Link(destination: page.url(day)) {
            VStack(spacing: 1) {
                Text(MonthCopy.number(day))
                    .font(Tokens.Typography.caption.font.weight(isToday ? .semibold : .regular))
                    .monospacedDigit()
                    .minimumScaleFactor(0.5)
                    .lineLimit(1)
                    .foregroundStyle(
                        isToday ? Tokens.Text.tint.color
                            : !inMonth ? Tokens.Text.tertiary.color
                            : CalendarDates.isWeekend(day) ? Tokens.Text.secondary.color : Tokens.Text.primary.color
                    )
                    .widgetAccentable(isToday)
                    .padding(2)
                    .frame(width: ring, height: ring)
                    .overlay {
                        if isToday {
                            Circle()
                                .strokeBorder(Tokens.Tint.base.color, lineWidth: 1.5)
                                .widgetAccentable()
                        }
                    }
                Circle()
                    .fill(Tokens.Text.secondary.color)
                    .frame(width: 4, height: 4)
                    .opacity(count > 0 ? 1 : 0)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(.rect)
        }
        // The link is the element, so VoiceOver and SpringBoard read the
        // day as a link.
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(MonthCopy.cell(day, count: count))
        .accessibilityAddTraits(isToday ? [.isLink, .isSelected] : .isLink)
    }
}
