import MemryCore
import SwiftUI

// Spec 007 CL021/CL030 (artboard 01). The week strip over Day (weekday letter,
// day number, the type dots of the day; today a tint circle with an ink
// number) and the all-day strip (spans with "Day 2 of 3", dashed date
// reminders).

struct CalendarWeekStrip: View {
    let days: [String]
    let selected: String
    let today: String
    let items: [CalendarItem]
    let select: (String) -> Void

    var body: some View {
        HStack(spacing: 0) {
            ForEach(days, id: \.self) { day in
                Button { select(day) } label: { cell(day) }
                    .buttonStyle(.plain)
                    .pointerHover(.row)
                    .frame(maxWidth: .infinity, minHeight: Tokens.Size.minimumHitArea)
                    .accessibilityLabel(Self.accessibleDay(day))
                    .accessibilityAddTraits(day == selected ? .isSelected : [])
                    .accessibilityIdentifier("calendar.strip.\(day)")
            }
        }
        .padding(.horizontal, Tokens.Space.medium)
        .padding(.bottom, Tokens.Space.small)
    }

    private func cell(_ day: String) -> some View {
        let isToday = day == today
        let isSelected = day == selected
        let weekend = CalendarDates.isWeekend(day)
        let dim = weekend && !isToday && !isSelected
        return VStack(spacing: Tokens.Space.tight) {
            Text(CalendarDates.start(of: day).formatted(.dateTime.weekday(.narrow)))
                .font(Tokens.Calendar.weekdayLetter.font)
                // Seven columns: AX sizes shrink to fit rather than wrap (CL090).
                .lineLimit(1)
                .minimumScaleFactor(0.5)
                .foregroundStyle(isToday ? Tokens.Text.tint.color : Tokens.Text.tertiary.color)
            Text(CalendarDates.dayNumber(day))
                .font(Tokens.Typography.body.font.weight(isToday || isSelected ? .semibold : .regular))
                .foregroundStyle(numberColor(isToday: isToday, isSelected: isSelected, dim: dim))
                .lineLimit(1)
                .minimumScaleFactor(0.4)
                .frame(width: Tokens.Calendar.dayCircle, height: Tokens.Calendar.dayCircle)
                .background {
                    if isToday {
                        Circle().fill(Tokens.Tint.base.color)
                    } else if isSelected {
                        Circle().fill(Tokens.Canvas.surfaceActive.color)
                    }
                }
            CalendarDayDots(items: items.filter { CalendarDates.covers($0, day) }, isToday: isToday)
        }
        .contentShape(.rect)
    }

    private func numberColor(isToday: Bool, isSelected: Bool, dim: Bool) -> Color {
        if isToday { return Tokens.Tint.foreground.color }
        if dim { return Tokens.Text.tertiary.color }
        return Tokens.Text.primary.color
    }

    static func accessibleDay(_ day: String) -> String {
        CalendarDates.accessibleDay(day)
    }
}

/// Up to three type dots (desktop `day-dots.ts`: distinct hues in type order).
struct CalendarDayDots: View {
    let items: [CalendarItem]
    var isToday = false
    var limit = 3

    var body: some View {
        HStack(spacing: 2) {
            ForEach(Array(hues.enumerated()), id: \.offset) { _, hue in
                Circle()
                    .fill(isToday ? Tokens.Text.tint.color : hue.rail.color)
                    .frame(width: Tokens.Calendar.dot, height: Tokens.Calendar.dot)
            }
        }
        .frame(height: Tokens.Calendar.dot)
        .accessibilityHidden(true)
    }

    private var hues: [Tokens.Calendar.Hue] {
        Self.distinctHues(items, limit: limit)
    }

    static func distinctHues(_ items: [CalendarItem], limit: Int = 3) -> [Tokens.Calendar.Hue] {
        guard limit > 0, !items.isEmpty else { return [] }
        if items.count == 1 { return [CalendarItemStyle.hue(items[0])] }
        var buckets: [[CalendarItem]] = Array(repeating: [], count: 8)
        for item in items {
            buckets[visualTypeRank(item.visualType)].append(item)
        }
        var seen: [Tokens.Calendar.Hue] = []
        seen.reserveCapacity(limit)
        for bucket in buckets {
            for item in bucket {
                let hue = CalendarItemStyle.hue(item)
                if !seen.contains(hue) {
                    seen.append(hue)
                    if seen.count >= limit { return seen }
                }
            }
        }
        return seen
    }

    private static func visualTypeRank(_ raw: String) -> Int {
        switch raw {
        case "event": 0
        case "external_event": 1
        case "task": 2
        case "reminder": 3
        case "snooze": 4
        case "note": 5
        case "note_date": 6
        default: 7
        }
    }
}

/// All-day and multi-day items for one day (Day) with "Day n of m".
struct CalendarAllDayStrip: View {
    let day: String
    let items: [CalendarItem]
    let now: Date
    let actions: CalendarGridActions
    /// Rows grow with Dynamic Type so AX text is not clipped (CL090).
    @ScaledMetric(relativeTo: .footnote) private var rowHeight: CGFloat = 24

    var body: some View {
        let spans = items.filter { $0.isSpanning && CalendarDates.covers($0, day) }
        if !spans.isEmpty {
            HStack(alignment: .top, spacing: 0) {
                Text(CalendarCopy.allDayLower)
                    .font(Tokens.Calendar.gutter.font)
                    .lineLimit(1)
                    .minimumScaleFactor(0.4)
                    .foregroundStyle(Tokens.Text.tertiary.color)
                    .frame(width: Tokens.Calendar.gutterWidth - Tokens.Space.small, alignment: .trailing)
                    .padding(.trailing, Tokens.Space.small)
                    .padding(.top, 3)
                // Up to three rows show; more scroll inside the strip (§6 CL031).
                ScrollView(.vertical) {
                VStack(spacing: 3) {
                    ForEach(spans, id: \.projectionId) { item in
                        CalendarChip(
                            item: item, now: now,
                            onComplete: item.isCompletableTask ? { actions.complete(item) } : nil,
                            spanLabel: label(item),
                            showsTime: CalendarDates.spanStart(item) == day
                        )
                        .frame(height: rowHeight)
                        .calendarItemMenu(actions.contextMenu, item: item)
                        .calendarChipOpen(item, action: actions.open)
                    }
                }
                }
                .frame(maxHeight: spans.count > 3 ? 3 * (rowHeight + 3) + 12 : nil)
                .fixedSize(horizontal: false, vertical: spans.count <= 3)
                .pullToQuickOpenOnStrip()
            }
            .padding(.trailing, Tokens.Space.medium)
            .padding(.vertical, Tokens.Space.small)
            .overlay(alignment: .bottom) {
                Rectangle().fill(Tokens.Line.border.color).frame(height: 0.5)
            }
        }
    }

    private func label(_ item: CalendarItem) -> String? {
        let total = CalendarDates.spanDays(item)
        guard total > 1 else { return nil }
        let index = CalendarDates.dayIndex(day) - CalendarDates.dayIndex(CalendarDates.spanStart(item)) + 1
        return CalendarCopy.dayOf(index, total)
    }
}
