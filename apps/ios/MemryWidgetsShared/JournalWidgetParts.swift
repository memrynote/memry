import SwiftUI
import WidgetKit

// #4927. The pieces of the Journal widget: the streak line, today's line, the
// week's dots and a day of the month grid. Heat is the core's activity level
// in the journal's heatmap colours (`Tokens.Journal.activity`); a tinted or
// clear Home Screen draws one colour, so the level there is its opacity. The
// preview is vault text: `privacySensitive()`, and its VoiceOver label leaves
// it out where the device redacts it.

/// A flame and "12-day streak", with "best 21" after it when asked.
struct JournalStreakLine: View {
    static let symbol = "flame.fill"

    let page: JournalWidgetPage
    var withBest = false

    var body: some View {
        HStack(spacing: Tokens.Space.tight) {
            Image(systemName: Self.symbol)
                .foregroundStyle(Tokens.Text.tint.color)
                .widgetAccentable()
                .accessibilityHidden(true)
            Text(JournalCopy.streak(page.streak))
                .foregroundStyle(Tokens.Text.primary.color)
            if withBest {
                Text(JournalCopy.best(page.longest))
                    .foregroundStyle(Tokens.Text.secondary.color)
            }
        }
        .font(Tokens.Typography.label.font)
        .monospacedDigit()
        .lineLimit(1)
        .minimumScaleFactor(0.7)
    }
}

/// Today: a check and the preview (or "Written today", or "Not on this
/// iPhone yet"), else the editor's placeholder.
struct JournalTodayLine: View {
    let page: JournalWidgetPage
    let lineLimit: Int

    var body: some View {
        let state = page.todayState
        let isPlaceholder = state == .unwritten || state == .notPulled
        HStack(alignment: .firstTextBaseline, spacing: Tokens.Space.tight) {
            if state != .unwritten {
                Image(systemName: "checkmark.circle.fill")
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.tint.color)
                    .widgetAccentable()
                    .accessibilityHidden(true)
            }
            Text(state.text)
                .font(isPlaceholder ? Tokens.Typography.body.font.italic() : Tokens.Typography.body.font)
                .foregroundStyle(isPlaceholder ? Tokens.Text.secondary.color : Tokens.Text.primary.color)
                .lineLimit(lineLimit)
                // A `Link` centres its lines otherwise.
                .multilineTextAlignment(.leading)
                .privacySensitive(state.isPreview)
        }
    }
}

extension View {
    /// Makes a `Link` to today the one accessibility element of its content,
    /// read as today's line; SpringBoard exposes a widget's link only then.
    func journalTodayLink(_ page: JournalWidgetPage) -> some View {
        modifier(JournalTodayLinkLabel(page: page))
    }
}

private struct JournalTodayLinkLabel: ViewModifier {
    let page: JournalWidgetPage
    @Environment(\.redactionReasons) private var redactions

    func body(content: Content) -> some View {
        content
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(JournalWidgetCopy.todayLabel(page.todayState, redacted: redactions.contains(.privacy)))
            .accessibilityAddTraits(.isLink)
    }
}

/// The seven days ending today: each weekday's initial over its heat dot,
/// today's ringed, each a link to its day.
struct JournalWeekDots: View {
    let page: JournalWidgetPage

    var body: some View {
        HStack(spacing: 4) {
            ForEach(page.week, id: \.self) { day in
                Link(destination: page.url(day)) {
                    VStack(spacing: 3) {
                        Text(MonthCopy.initial(day))
                            .font(Tokens.Calendar.weekdayLetter.font)
                            .foregroundStyle(day == page.today ? Tokens.Text.tint.color : Tokens.Text.tertiary.color)
                            .widgetAccentable(day == page.today)
                        JournalHeatDot(level: page.level(day), isToday: day == page.today)
                            .frame(width: 16, height: 16)
                    }
                    .frame(minWidth: 16)
                    .contentShape(.rect)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(JournalWidgetCopy.cell(day, hasEntry: page.entries[day] != nil))
                .accessibilityAddTraits(day == page.today ? [.isLink, .isSelected] : .isLink)
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.large)
    }
}

/// A day's heat: filled by level, a hollow ring with no characters.
struct JournalHeatDot: View {
    let level: Int
    var isToday = false
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        ZStack {
            if level > 0 {
                Circle().fill(fill).widgetAccentable()
            } else {
                Circle().strokeBorder(Tokens.Journal.activityEmpty.color, lineWidth: 1.5)
            }
            if isToday {
                Circle()
                    .strokeBorder(Tokens.Tint.base.color, lineWidth: 1.5)
                    .padding(-3)
                    .widgetAccentable()
            }
        }
    }

    private var fill: Color {
        mode == .fullColor
            ? Tokens.Journal.activity(UInt8(clamping: level)).color
            : Tokens.Text.primary.color.opacity(0.25 + 0.1875 * Double(min(level, 4)))
    }
}

/// One day of the month grid: its number, ringed when it is today, its heat
/// dot under it when it has an entry; a link to that day's page.
struct JournalDayCell: View {
    let page: JournalWidgetPage
    let day: String
    /// The ring's diameter, which the number fits inside.
    let ring: CGFloat

    var body: some View {
        let isToday = day == page.today
        let inMonth = day.prefix(7) == page.today.prefix(7)
        let level = page.level(day)
        Link(destination: page.url(day)) {
            VStack(spacing: 1) {
                Text(MonthCopy.number(day))
                    .font(Tokens.Typography.caption.font.weight(isToday ? .semibold : .regular))
                    .monospacedDigit()
                    .minimumScaleFactor(0.5)
                    .lineLimit(1)
                    .foregroundStyle(
                        isToday ? Tokens.Text.tint.color
                            : inMonth ? Tokens.Text.primary.color : Tokens.Text.tertiary.color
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
                JournalHeatDot(level: level)
                    .frame(width: 7, height: 7)
                    .opacity(page.entries[day] == nil ? 0 : inMonth ? 1 : 0.5)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(.rect)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(JournalWidgetCopy.cell(day, hasEntry: page.entries[day] != nil))
        .accessibilityAddTraits(isToday ? [.isLink, .isSelected] : .isLink)
    }
}
