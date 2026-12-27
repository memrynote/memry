import MemryCore
import SwiftUI

// #4351 (D8, D9), #4380. The Day Panel (desktop `global-day-panel.tsx`,
// ⇧⌘B), which is also the Journal rail (DESIGN.md › Tablet › Side rails): the
// day with ‹ › and Today (not on the Journal day, whose toolbar has them) and
// a hide button, a mini month calendar that jumps to a day and marks
// the days with an entry, the day's tasks and events, and the same day in
// other years. No statistics, no AI connections. `DayPanelHost` lays it
// beside every page (the Journal inside its stack, `JournalDayPanelBeside`)
// in its own `Tokens.Size.rail` of width, so the page never slides under it. On the journal page it follows the shown day and a picked
// day opens there; elsewhere it shows today until stepped (`SideRails`).

extension EnvironmentValues {
    /// The day screen shows the rail, which carries the day's tasks; the
    /// Day section under the entry then stays out of the way.
    @Entry var journalRailShown = false
}

struct DayPanelRail: View {
    let store: JournalStore
    let date: String
    /// The header's ‹ › and Today; `nil` on the Journal day, whose toolbar
    /// has them.
    let step: ((String) -> Void)?
    /// A day picked in the calendar or On this day.
    let pick: (String) -> Void
    let hide: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Tokens.Space.section) {
                header
                JournalMiniMonth(store: store, date: date, show: pick)
                JournalDayAgenda(date: date, today: store.clock.today)
                JournalOnThisDay(store: store, date: date, show: pick)
            }
            .padding(Tokens.Space.medium)
        }
        .pullToQuickOpen()
        .dayPanelColumn()
    }

    /// The day, stepped a day at a time as on desktop's panel, and the
    /// panel's hide button.
    private var header: some View {
        HStack(spacing: 0) {
            Text(date == store.clock.today ? JournalCopy.today : JournalCopy.inlineTitle(date))
                .font(Tokens.Typography.heading.font)
                .foregroundStyle(Tokens.Text.primary.color)
                .lineLimit(1)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("dayPanel.date")
            Spacer(minLength: Tokens.Space.small)
            if let step {
                if date != store.clock.today {
                    Button(JournalCopy.today) { step(store.clock.today) }
                        .accessibilityLabel(JournalCopy.goToToday)
                        .frame(minHeight: Tokens.Size.minimumHitArea)
                        .accessibilityIdentifier("dayPanel.today")
                }
                dayStep(-1, label: JournalCopy.previousDay, symbol: "chevron.backward", id: "previous", step: step)
                dayStep(1, label: JournalCopy.nextDay, symbol: "chevron.forward", id: "next", step: step)
            }
            DayPanelHideButton(hide: hide)
        }
    }

    private func dayStep(_ offset: Int, label: String, symbol: String, id: String, step: @escaping (String) -> Void) -> some View {
        Button(label, systemImage: symbol) { step(JournalDates.adding(offset, to: date)) }
            .labelStyle(.iconOnly)
            .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
            .contentShape(.rect)
            .accessibilityIdentifier("dayPanel.\(id)")
    }
}

/// The panel while the vault's journal is not open: why it could not be
/// opened (the Journal page's own error), or loading.
struct DayPanelUnavailable: View {
    let failure: UserFacingError?
    let hide: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.section) {
            HStack(spacing: 0) {
                Text(JournalCopy.Rail.label)
                    .font(Tokens.Typography.heading.font)
                    .foregroundStyle(Tokens.Text.primary.color)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: Tokens.Space.small)
                DayPanelHideButton(hide: hide)
            }
            if let failure {
                ErrorNotice(error: failure, code: nil)
            } else {
                ProgressView(JournalCopy.loading)
                    .frame(maxWidth: .infinity)
            }
            Spacer(minLength: 0)
        }
        .padding(Tokens.Space.medium)
        .dayPanelColumn()
    }
}

/// Closes the panel; the page's toolbar button opens it again.
private struct DayPanelHideButton: View {
    let hide: () -> Void

    var body: some View {
        Button(JournalCopy.Rail.hide, systemImage: "calendar.day.timeline.trailing", action: hide)
            .labelStyle(.iconOnly)
            .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
            .contentShape(.rect)
            .accessibilityIdentifier("dayPanel.hide")
    }
}

private extension View {
    /// The panel's own `Tokens.Size.rail` beside the page, behind a hairline.
    func dayPanelColumn() -> some View {
        frame(width: Tokens.Size.rail)
            .background(Tokens.Canvas.background.color)
            .overlay(alignment: .leading) {
                Rectangle()
                    .fill(Tokens.Line.border.color)
                    .frame(width: Tokens.Size.hairline)
                    .ignoresSafeArea()
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(JournalCopy.Rail.label)
            .accessibilityIdentifier("dayPanel")
    }
}

/// The month around the shown day. ‹ › page the months without moving the
/// day; a tap on a day shows it.
private struct JournalMiniMonth: View {
    let store: JournalStore
    let date: String
    let show: (String) -> Void

    @Environment(\.calendarStore) private var calendar
    /// The first of the month on show, or `nil` to follow `date`.
    @State private var paged: String?
    @State private var leaseId = UUID()

    private var first: String { paged ?? String(date.prefix(7)) + "-01" }
    private var monthKey: String { String(first.prefix(7)) }
    private var weekStartsOn: Int { calendar?.weekStartsOn ?? 1 }

    var body: some View {
        let (year, month) = JournalDates.yearMonth(first)
        let marked = Set(store.month(year: year, month: month)?.days.filter(\.hasEntry).map(\.date) ?? [])
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            header(year: year, month: month)
            Grid(horizontalSpacing: 0, verticalSpacing: 0) {
                GridRow {
                    ForEach(0 ..< 7, id: \.self) { column in
                        Text(JournalCopy.weekdayHead(column + weekStartsOn))
                            .font(Tokens.Typography.caption.font)
                            .foregroundStyle(Tokens.Text.tertiary.color)
                            .frame(maxWidth: .infinity)
                            .accessibilityHidden(true)
                    }
                }
                let days = CalendarDates.monthGrid(first, weekStartsOn: weekStartsOn)
                ForEach(0 ..< days.count / 7, id: \.self) { week in
                    GridRow {
                        ForEach(days[week * 7 ..< week * 7 + 7], id: \.self) { day in
                            cell(day, inMonth: day.hasPrefix(String(first.prefix(7))), marked: marked.contains(day))
                        }
                    }
                }
            }
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        }
        .onChange(of: date) { paged = nil }
        .onAppear { store.setActiveMonths([monthKey], owner: leaseId) }
        .onChange(of: monthKey) { _, key in store.setActiveMonths([key], owner: leaseId) }
        .onDisappear { store.releaseActiveMonths(owner: leaseId) }
        // A write or a sync pass re-reads the active month in the store.
        .task(id: first) { await store.loadMonthIfNeeded(year: year, month: month) }
        .accessibilityIdentifier("journal.rail.month")
    }

    private func header(year: Int, month: Int) -> some View {
        HStack(spacing: 0) {
            Text(JournalCopy.monthAndYear(year: year, month: month))
                .font(Tokens.Typography.label.font.weight(.semibold))
                .foregroundStyle(Tokens.Text.primary.color)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: Tokens.Space.small)
            step(-1, label: JournalCopy.Rail.previousMonth, symbol: "chevron.backward", id: "previous")
            step(1, label: JournalCopy.Rail.nextMonth, symbol: "chevron.forward", id: "next")
        }
    }

    private func step(_ offset: Int, label: String, symbol: String, id: String) -> some View {
        Button(label, systemImage: symbol) {
            let (year, month) = JournalDates.yearMonth(first)
            let moved = JournalMonthStep.shifted(year: year, month: month, by: offset)
            paged = JournalDates.firstOfMonth(year: moved.year, month: moved.month)
        }
        .labelStyle(.iconOnly)
        .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
        .contentShape(.rect)
        .accessibilityIdentifier("journal.rail.month.\(id)")
    }

    private func cell(_ day: String, inMonth: Bool, marked: Bool) -> some View {
        let isShown = day == date
        let isToday = day == store.clock.today
        return Button { show(day) } label: {
            VStack(spacing: 2) {
                Text(verbatim: "\(JournalDates.day(day))")
                    .font(Tokens.Typography.supporting.font.monospacedDigit().weight(isShown || isToday ? .semibold : .regular))
                    .foregroundStyle(numberColor(isShown: isShown, isToday: isToday, inMonth: inMonth))
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
                    .frame(width: Tokens.Calendar.dayCircle, height: Tokens.Calendar.dayCircle)
                    .background {
                        // The Calendar week strip's marks: today in the tint,
                        // the selected day on the active surface.
                        if isToday {
                            Circle().fill(Tokens.Tint.base.color)
                        } else if isShown {
                            Circle().fill(Tokens.Canvas.surfaceActive.color)
                        }
                    }
                Circle()
                    .fill(marked ? Tokens.Journal.activity(2).color : .clear)
                    .frame(width: 4, height: 4)
            }
            .frame(maxWidth: .infinity, minHeight: Tokens.Size.minimumHitArea)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .modifier(TaskDayDropTarget(day: day))
        .accessibilityLabel(JournalCopy.Rail.dayCell(day, hasEntry: marked))
        .accessibilityAddTraits(isShown ? [.isButton, .isSelected] : .isButton)
        .accessibilityValue(isToday ? JournalCopy.today : "")
        .accessibilityIdentifier("journal.rail.day.\(day)")
    }

    private func numberColor(isShown: Bool, isToday: Bool, inMonth: Bool) -> Color {
        if isToday { return Tokens.Tint.foreground.color }
        if isShown { return Tokens.Text.primary.color }
        return inMonth ? Tokens.Text.primary.color : Tokens.Text.tertiary.color
    }
}
