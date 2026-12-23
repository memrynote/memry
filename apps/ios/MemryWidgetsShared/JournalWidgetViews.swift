import SwiftUI
import WidgetKit

// #4927. The Journal widget's entry view. Small draws the streak over today's
// line; medium today's date and line on the leading side and the seven days
// ending today as heat dots under the streak on the trailing side; large the
// month as a heat grid (the Month widget's grid) between the streak with the
// best and today's line. The Lock Screen draws the streak. Small and the Lock
// Screen open today with one `widgetURL`; from medium up every dot and cell
// is a `Link` to its day and the rest of the tile a `Link` to today, with no
// `widgetURL`. The view takes its family as a parameter, because
// `widgetFamily` has no public setter.

struct JournalWidgetView: View {
    let family: WidgetFamily
    let entry: JournalWidgetEntry

    var body: some View {
        switch entry.state {
        case let .content(page):
            content(page)
                // Past this size the date and the streak no longer share a
                // line with the dots.
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .containerBackground(for: .widget) { background }
        case .empty, .noSnapshot, .stale, .moduleOff:
            if let message = entry.state.message {
                WidgetMessageView(family: family, message: message)
            }
        }
    }

    @ViewBuilder private func content(_ page: JournalWidgetPage) -> some View {
        switch family {
        case .accessoryInline:
            Label(JournalCopy.streak(page.streak), systemImage: JournalStreakLine.symbol)
                .widgetURL(page.url(nil))
        case .accessoryCircular:
            JournalCircularView(page: page)
                .widgetURL(page.url(nil))
        case .systemSmall:
            JournalSmallView(page: page)
                .widgetURL(page.url(nil))
        case .systemMedium:
            JournalMediumView(page: page)
        default:
            JournalLargeView(page: page)
        }
    }

    private var background: some View {
        WidgetFamilies.isAccessory(family) ? Color.clear : Tokens.Canvas.background.color
    }
}

/// The streak number over a flame.
private struct JournalCircularView: View {
    let page: JournalWidgetPage

    var body: some View {
        ZStack {
            AccessoryWidgetBackground()
            VStack(spacing: 0) {
                Image(systemName: JournalStreakLine.symbol)
                    .font(.system(size: 13, weight: .semibold))
                    .widgetAccentable()
                Text(page.streak, format: .number)
                    .font(.system(size: 20, weight: .semibold, design: .rounded))
                    .monospacedDigit()
                    .minimumScaleFactor(0.5)
                    .lineLimit(1)
            }
            .padding(4)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(JournalCopy.streak(page.streak))
    }
}

/// The streak, and today's line at the bottom.
private struct JournalSmallView: View {
    let page: JournalWidgetPage

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            JournalStreakLine(page: page)
            Spacer(minLength: 0)
            JournalTodayLine(page: page, lineLimit: 3)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// Today's date and line beside the streak and the week's dots.
private struct JournalMediumView: View {
    let page: JournalWidgetPage

    var body: some View {
        HStack(alignment: .top, spacing: Tokens.Space.inset) {
            Link(destination: page.url(nil)) {
                VStack(alignment: .leading, spacing: Tokens.Space.small) {
                    WidgetHeader(module: .journal, title: JournalWidgetCopy.date(page.today))
                    JournalTodayLine(page: page, lineLimit: 4)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .contentShape(.rect)
            }
            .journalTodayLink(page)
            VStack(alignment: .trailing, spacing: Tokens.Space.small) {
                Link(destination: page.url(nil)) {
                    JournalStreakLine(page: page)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(JournalCopy.streak(page.streak))
                .accessibilityAddTraits(.isLink)
                Spacer(minLength: 0)
                JournalWeekDots(page: page)
            }
            .fixedSize(horizontal: true, vertical: false)
        }
    }
}

/// The month's title, the streak with the best, the heat grid and today's line.
private struct JournalLargeView: View {
    let page: JournalWidgetPage

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            Link(destination: page.url(nil)) {
                VStack(alignment: .leading, spacing: Tokens.Space.tight) {
                    WidgetHeader(module: .journal, title: MonthCopy.title(page.today))
                    JournalStreakLine(page: page, withBest: true)
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(MonthCopy.title(page.today)), \(JournalWidgetCopy.streakAndBest(page))")
            .accessibilityAddTraits(.isLink)
            MonthGridLayout(grid: page.grid) { day, ring in
                JournalDayCell(page: page, day: day, ring: ring)
            }
            .frame(height: 172)
            Link(destination: page.url(nil)) {
                JournalTodayLine(page: page, lineLimit: 3)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .contentShape(.rect)
            }
            .journalTodayLink(page)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}
