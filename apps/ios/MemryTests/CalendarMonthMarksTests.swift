import Foundation
import MemryCore
import Testing

@testable import Memry

// #4926. `calendar.json`'s marks through a real vault and the real core: the
// days of this month and the next that carry a mark are the days on which
// the Calendar's month view shows items other than tasks, each with that
// many; a day outside the two months carries none.

@MainActor
@Suite("Calendar month marks", .serialized)
struct CalendarMonthMarksTests {
    /// An all-day item from `from` through `through`.
    private func span(_ vault: CalendarTestVault, _ title: String, from: String, through: String) throws {
        _ = try vault.calendar.createEvent(draft: CalendarEventDraft(
            title: title, description: nil, location: nil, startAt: CalendarDates.iso(CalendarDates.start(of: from)),
            endAt: CalendarDates.iso(CalendarDates.start(of: CalendarDates.addDays(through, 1))),
            timezone: TimeZone.current.identifier, isAllDay: true, targetCalendarId: nil, color: nil
        ))
    }

    /// What the Calendar's month view shows on each day of the months of
    /// `anchors`, minus tasks, the way the screen reads it.
    private func monthViews(_ vault: CalendarTestVault, anchors: [String]) async -> [String: Int] {
        let store = CalendarStore(core: vault.calendar, vaultId: vault.vaultId, filler: nil, tasks: nil)
        await store.refreshSources()
        var counts: [String: Int] = [:]
        for anchor in anchors {
            let window = CalendarPeriods.window(.month, anchor: anchor, weekStartsOn: 1, zoom: .months)
            await store.fetch(window)
            let items = store.items(in: window)
            for day in CalendarDates.monthGrid(anchor, weekStartsOn: 1) where day.prefix(7) == anchor.prefix(7) {
                let shown = items.filter { $0.visualType != "task" && CalendarDates.covers($0, day) }.count
                if shown > 0 { counts[day] = shown }
            }
        }
        return counts
    }

    @Test("marks are the days the month view shows items on, for this month and the next")
    func marksMatchTheMonthView() async throws {
        let vault = try CalendarTestVault()
        defer { vault.cleanUp() }
        try vault.seed()
        let first = String(vault.today.prefix(7)) + "-01"
        let next = CalendarDates.addMonths(first, 1)
        let lastOfMonth = CalendarDates.addDays(next, -1)
        try vault.event("Widget past", day: -40, hour: 9)
        try vault.event("Widget later", day: 20, hour: 9)
        try vault.event("Widget much later", day: 40, hour: 9)
        try vault.event("Widget far", day: 75, hour: 9)
        try vault.event("Widget second", day: 20, hour: 14)
        // Across the turn of the month: marks the last day and the next two.
        try span(vault, "Widget conference", from: lastOfMonth, through: CalendarDates.addDays(next, 1))

        let file = try vault.export()
        let marks = try #require(file.marks)
        let expected = await monthViews(vault, anchors: [first, next])

        #expect(marks == expected)
        #expect(marks[vault.today] ?? 0 >= 3, "today has the standup, the review and the offsite")
        #expect(marks[lastOfMonth] != nil && marks[CalendarDates.addDays(next, 1)] != nil)
        #expect(marks[CalendarDates.addDays(vault.today, -40)] == nil)
        #expect(marks.keys.allSatisfy { $0 >= first && $0 < CalendarDates.addMonths(first, 2) })
        // The agenda's days come from the same read.
        #expect(file.days.count == CalendarSnapshot.dayCount)
    }

    @Test("with the content switch off the marks stay, and with Calendar off there are none")
    func contentOffAndModuleOff() throws {
        let vault = try CalendarTestVault()
        defer { vault.cleanUp() }
        try vault.seed()
        let shown = try vault.export()
        let hidden = try vault.export(showContent: false)
        #expect(hidden.marks == shown.marks && !(shown.marks ?? [:]).isEmpty)
        #expect(try vault.export(calendarOn: false).marks == nil)
    }
}
