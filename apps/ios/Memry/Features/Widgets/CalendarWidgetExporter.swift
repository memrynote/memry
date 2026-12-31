import Foundation
import MemryCore

// #4925. `calendar.json`: the agenda of seven local days from the day of the
// write, each the items the Calendar's day view shows for it minus tasks
// (`JournalDayScheduleItems.on`). It reads one core range covering the seven
// days, adds this iPhone's calendars and applies the user's type and source
// switches (`CalendarStore.visible`), all inside the writer's one core job,
// so no read of a run sees a different vault state. It reads the Calendar's
// view state and never writes it, and it never fetches a feed: external
// events are as fresh as the app's last sync pass. Only an item's title
// reaches the app group, never its description (R12), and no title with the
// content switch off; nor then a note property's projection id, which holds
// the property's name. Each day keeps the first `idLimit` of its items not
// over at the write, counts them all and notes where the first it drops
// starts: that bounds the file and every widget entry built from it, and the
// widget draws stale where the kept ones no longer tell the day.
// #4926: the same read spans the write day's month and the next one, and
// `marks` counts each of their days with the agenda's rule, so the Month
// widget's dots are the days the Calendar shows items on.

struct CalendarWidgetExporter: WidgetSnapshotExporter {
    let kinds = [WidgetKind.upNext, WidgetKind.month, WidgetKind.today]
    /// Most items one day keeps.
    static let idLimit = 100
    /// The defaults suite the Calendar keeps its view state in; nil is the app's.
    var defaultsSuite: String?

    /// Titles, with the content switch on.
    let carriesContent = true

    struct ScheduleWindow: Sendable {
        let today: String
        let marksStart: String
        let marksEnd: String
        let now: Date
        let timeZone: TimeZone
    }

    struct ScheduleResult: Equatable, Sendable {
        let days: [CalendarSnapshot.Day]
        let items: [String: CalendarSnapshot.Item]
        let marks: [String: Int]
    }

    private struct AgendaEntry {
        let item: CalendarItem
        let isSpanning: Bool
        let startDate: Date
        let endDate: Date?
    }

    func build(_ context: WidgetExportContext) throws -> CalendarSnapshot {
        var file = CalendarSnapshot(vaultId: context.vault.id(), writtenAt: context.now, days: [], items: [:])
        // With Calendar off the file holds no day: the widget draws module-off.
        guard context.device.features.calendar else { return file }
        let core = try context.vault.calendar(store: context.secureStore)
        let defaults = defaultsSuite.flatMap(UserDefaults.init(suiteName:)) ?? .standard
        let state = CalendarViewState.load(vaultId: file.vaultId, defaults: defaults)
        let sources = try core.sources()
        let showNotes = try core.setting(path: "calendar.showNotesOnCalendar") == "true"
        let timeZone = TimeZone.current
        let today = CalendarDates.key(context.now, timeZone: timeZone)
        // From the first of this month to the first of the month after
        // next: the seven days of the agenda always fall inside it.
        let month = String(today.prefix(7)) + "-01"
        let monthEnd = CalendarDates.addMonths(month, 2)
        let start = CalendarDates.start(of: month, timeZone: timeZone)
        let end = CalendarDates.start(of: monthEnd, timeZone: timeZone)
        let window = CalendarWindow(startAt: CalendarDates.iso(start), endAt: CalendarDates.iso(end))
        let zone = CalendarDates.zone(from: start, to: end, timeZone: timeZone)
        let ranged = try core.range(
            request: CalendarStore.rangeRequest(window, state: state, showNotesOnCalendar: showNotes), zone: zone
        )
        let local = try CalendarEventKitStore.savedItems(from: start, to: end, zone: zone.identifier, synced: sources, core: core)
        let visible = CalendarStore.visible(CalendarStore.merged(ranged, local: local), state: state, sources: sources)
        let schedule = Self.snapshotSchedule(
            visible: visible,
            window: ScheduleWindow(
                today: today,
                marksStart: month,
                marksEnd: monthEnd,
                now: context.now,
                timeZone: timeZone
            ),
            showContent: context.device.showContent
        )
        file.days = schedule.days
        file.items = schedule.items
        file.marks = schedule.marks
        return file
    }

    /// Single-pass O(N) bucketing of both the 7-day agenda and the 2-month
    /// marks, matching `JournalDayScheduleItems.on` ordering and filtering.
    static func snapshotSchedule(
        visible: [CalendarItem],
        window: ScheduleWindow,
        showContent: Bool
    ) -> ScheduleResult {
        let marksStartIndex = CalendarDates.dayIndex(window.marksStart)
        let marksEndIndex = CalendarDates.dayIndex(window.marksEnd)
        let marksDayCount = max(marksEndIndex - marksStartIndex, 0)
        let agendaStartIndex = CalendarDates.dayIndex(window.today)
        let agendaEndIndex = agendaStartIndex + CalendarSnapshot.dayCount
        let offsets = CalendarZoneOffsets(
            timeZone: window.timeZone,
            from: CalendarDates.utcMidnight(dayIndex: min(marksStartIndex, agendaStartIndex)),
            to: CalendarDates.utcMidnight(dayIndex: max(marksEndIndex, agendaEndIndex))
        )

        var counts = [Int](repeating: 0, count: marksDayCount)
        var buckets = [[AgendaEntry]](repeating: [], count: CalendarSnapshot.dayCount)

        for item in visible where item.visualType != "task" {
            guard let slice = CalendarDates.daySpanSlice(item, offsets: offsets) else { continue }
            if marksDayCount > 0 {
                let low = max(slice.startIndex, marksStartIndex)
                let high = min(slice.endIndex, marksEndIndex - 1)
                if low <= high {
                    for dayIndex in low ... high { counts[dayIndex - marksStartIndex] += 1 }
                }
            }
            let agendaLow = max(slice.startIndex, agendaStartIndex)
            let agendaHigh = min(slice.endIndex, agendaEndIndex - 1)
            if agendaLow <= agendaHigh {
                let startDate = slice.startDate ?? Date()
                if !item.isAllDay && window.now >= (slice.endDate ?? startDate) { continue }
                let entry = AgendaEntry(
                    item: item,
                    isSpanning: item.isAllDay || slice.isMultiDay,
                    startDate: startDate,
                    endDate: slice.endDate
                )
                for dayIndex in agendaLow ... agendaHigh {
                    buckets[dayIndex - agendaStartIndex].append(entry)
                }
            }
        }

        let (days, items) = buildAgendaDays(
            buckets: &buckets,
            agendaStartIndex: agendaStartIndex,
            showContent: showContent,
            timeZone: window.timeZone
        )
        return ScheduleResult(
            days: days,
            items: items,
            marks: buildMarks(counts: counts, startIndex: marksStartIndex)
        )
    }

    private static func buildAgendaDays(
        buckets: inout [[AgendaEntry]],
        agendaStartIndex: Int,
        showContent: Bool,
        timeZone: TimeZone
    ) -> ([CalendarSnapshot.Day], [String: CalendarSnapshot.Item]) {
        var ids: [String: String] = [:]
        var items: [String: CalendarSnapshot.Item] = [:]
        var days: [CalendarSnapshot.Day] = []
        days.reserveCapacity(CalendarSnapshot.dayCount)

        for offset in 0 ..< CalendarSnapshot.dayCount {
            if buckets[offset].count > 1 {
                buckets[offset].sort { lhs, rhs in
                    lhs.isSpanning != rhs.isSpanning ? lhs.isSpanning : lhs.startDate < rhs.startDate
                }
            }
            let left = buckets[offset]
            let agenda = left.prefix(Self.idLimit)
            for entry in agenda where ids[entry.item.projectionId] == nil {
                let projectionId = entry.item.projectionId
                let id = showContent || !projectionId.hasPrefix("note:")
                    ? projectionId : "\(CalendarSnapshot.standInPrefix)\(ids.count)"
                ids[projectionId] = id
                items[id] = CalendarSnapshot.Item(
                    entry.item,
                    startAt: entry.startDate,
                    endAt: entry.endDate,
                    showContent: showContent
                )
            }
            let day = CalendarDates.key(dayIndex: agendaStartIndex + offset)
            days.append(CalendarSnapshot.Day(
                date: day,
                items: agenda.compactMap { ids[$0.item.projectionId] },
                startAt: CalendarDates.start(of: day, timeZone: timeZone),
                count: left.count,
                coveredUntil: left.dropFirst(Self.idLimit).map(\.startDate).min()
            ))
        }
        return (days, items)
    }

    private static func buildMarks(counts: [Int], startIndex: Int) -> [String: Int] {
        var marks: [String: Int] = [:]
        marks.reserveCapacity(counts.count)
        for offset in counts.indices where counts[offset] > 0 {
            marks[CalendarDates.key(dayIndex: startIndex + offset)] = counts[offset]
        }
        return marks
    }

    /// Each day in `[first, end)` the agenda's rule lists items on, with
    /// how many.
    static func marks(
        from first: String,
        to end: String,
        in items: [CalendarItem],
        timeZone: TimeZone = .current
    ) -> [String: Int] {
        guard let firstParts = CalendarDates.parseYMD(first),
              let endParts = CalendarDates.parseYMD(end)
        else { return [:] }
        let startIndex = CalendarDates.dayIndex(year: firstParts.year, month: firstParts.month, day: firstParts.day)
        let endIndex = CalendarDates.dayIndex(year: endParts.year, month: endParts.month, day: endParts.day)
        let dayCount = endIndex - startIndex
        guard dayCount > 0 else { return [:] }
        let offsets = CalendarZoneOffsets(
            timeZone: timeZone,
            from: CalendarDates.utcMidnight(dayIndex: startIndex),
            to: CalendarDates.utcMidnight(dayIndex: endIndex)
        )
        var counts = [Int](repeating: 0, count: dayCount)
        for item in items where item.visualType != "task" {
            guard let slice = CalendarDates.daySpanSlice(item, offsets: offsets) else { continue }
            let low = max(slice.startIndex, startIndex)
            let high = min(slice.endIndex, endIndex - 1)
            guard low <= high else { continue }
            for dayIndex in low ... high { counts[dayIndex - startIndex] += 1 }
        }
        return buildMarks(counts: counts, startIndex: startIndex)
    }
}

private extension CalendarSnapshot.Item {
    init(_ item: CalendarItem, startAt: Date, endAt: Date?, showContent: Bool) {
        self.init(
            title: showContent ? item.title : nil,
            startAt: startAt,
            endAt: endAt,
            isAllDay: item.isAllDay,
            color: item.displayColor,
            kind: item.visualType
        )
    }
}
