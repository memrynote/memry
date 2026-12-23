import SwiftUI
import WidgetKit

// #4925. The agenda row, the day header and the next-item block the Up Next
// widget draws, in the Calendar chip's vocabulary: a rail in the item's hue
// (`Tokens.Calendar`), the title in ink, the time in the hue's meta ink. The
// title is vault text: `privacySensitive()`, so a locked device redacts it,
// and VoiceOver does not read it there either.

extension CalendarSnapshot.Item {
    /// The Calendar chip's hue: the item's own colour, else its type's.
    var hue: Tokens.Calendar.Hue {
        color.flatMap(Tokens.Calendar.hue(hex:)) ?? Tokens.Calendar.hue(visualType: kind)
    }

    /// The title as VoiceOver reads it: nothing where a locked device
    /// redacts it, because a label is not redacted with the view it names.
    func accessibilityTitle(redactions: RedactionReasons) -> String {
        redactions.contains(.privacy) ? "" : displayTitle
    }
}

/// The rail every row and the next block start with.
struct CalendarWidgetRail: View {
    let item: CalendarSnapshot.Item

    var body: some View {
        RoundedRectangle(cornerRadius: Tokens.Calendar.railWidth / 2)
            .fill(item.hue.rail.color)
            .frame(width: Tokens.Calendar.railWidth)
            .widgetAccentable()
            .accessibilityHidden(true)
    }
}

/// One item of the agenda: rail, title and time on one line.
struct CalendarWidgetRow: View {
    let row: UpNextRow
    let now: Date
    /// The start alone, where the column is narrow.
    var isCompact = false

    var body: some View {
        HStack(spacing: Tokens.Space.small) {
            CalendarWidgetRail(item: row.item)
            Text(row.item.displayTitle)
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.primary.color)
                .lineLimit(1)
                .privacySensitive()
            Spacer(minLength: Tokens.Space.tight)
            Text(time)
                .font(Tokens.Calendar.chipMeta.font)
                .foregroundStyle(row.item.hue.meta.color)
                .lineLimit(1)
                .layoutPriority(1)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    /// The row's time: "Now" while it runs.
    var time: String {
        if row.item.isRunning(at: now) { return UpNextCopy.now }
        if isCompact, !row.item.isAllDay { return UpNextCopy.clock(row.item.startAt) }
        return UpNextCopy.time(row.item)
    }
}

/// The name of a day over its rows: "Today", "Tomorrow", "Friday".
struct CalendarWidgetDayHeader: View {
    let title: String

    var body: some View {
        Text(title)
            .font(Tokens.Typography.caption.font.weight(.semibold))
            .foregroundStyle(Tokens.Text.secondary.color)
            .lineLimit(1)
            .accessibilityAddTraits(.isHeader)
    }
}

/// The next item: rail, title, time, the day when it is not today, and how
/// long until it starts or, while it runs, until it ends. The relative time
/// is a self-updating `Text`, so it needs no timeline entry.
struct UpNextBlock: View {
    let row: UpNextRow
    let page: UpNextPage
    var titleLines = 2
    /// The relative time; left out where a large text size leaves no room.
    var showsRelative = true

    var body: some View {
        HStack(alignment: .top, spacing: Tokens.Space.small) {
            CalendarWidgetRail(item: row.item)
            VStack(alignment: .leading, spacing: 2) {
                Text(row.item.displayTitle)
                    .font(Tokens.Typography.label.font.weight(.semibold))
                    .foregroundStyle(Tokens.Text.primary.color)
                    .lineLimit(titleLines)
                    .privacySensitive()
                Text(UpNextCopy.time(row.item))
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(row.item.hue.meta.color)
                    .lineLimit(1)
                if row.day != page.today {
                    Text(UpNextCopy.day(row.day, today: page.today))
                        .font(Tokens.Typography.caption.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                        .lineLimit(1)
                }
                if showsRelative {
                    relative
                        .font(Tokens.Typography.caption.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                        .lineLimit(2)
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var relative: some View {
        let item = row.item
        if item.isRunning(at: page.now), let end = item.endAt {
            Text("Ends \(Text(.currentDate, format: Self.reference(end)))")
        } else if !item.isAllDay {
            Text(.currentDate, format: Self.reference(item.startAt))
        }
    }

    private static func reference(_ date: Date) -> SystemFormatStyle.DateReference {
        .reference(to: date, allowedFields: [.day, .hour, .minute], maxFieldCount: 1)
    }
}
