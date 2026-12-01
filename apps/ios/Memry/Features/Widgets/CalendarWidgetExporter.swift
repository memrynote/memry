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

    func build(_ context: WidgetExportContext) throws -> CalendarSnapshot {
        var file = CalendarSnapshot(vaultId: context.vault.id(), writtenAt: context.now, days: [], items: [:])
        // With Calendar off the file holds no day: the widget draws module-off.
        guard context.device.features.calendar else { return file }
        let core = try context.vault.calendar(store: context.secureStore)
        let defaults = defaultsSuite.flatMap(UserDefaults.init(suiteName:)) ?? .standard
        let state = CalendarViewState.load(vaultId: file.vaultId, defaults: defaults)
        let sources = try core.sources()
        let showNotes = try core.setting(path: "calendar.showNotesOnCalendar") == "true"
        let today = CalendarDates.key(context.now)
        // From the first of this month to the first of the month after
        // next: the seven days of the agenda always fall inside it.
        let month = String(today.prefix(7)) + "-01"
        let start = CalendarDates.start(of: month)
        let end = CalendarDates.start(of: CalendarDates.addMonths(month, 2))
        let window = CalendarWindow(startAt: CalendarDates.iso(start), endAt: CalendarDates.iso(end))
        let zone = CalendarDates.zone(from: start, to: end)
        let ranged = try core.range(
            request: CalendarStore.rangeRequest(window, state: state, showNotesOnCalendar: showNotes), zone: zone
        )
        let local = CalendarEventKitStore.savedItems(from: start, to: end, zone: zone.identifier, synced: sources)
        let visible = CalendarStore.visible(CalendarStore.merged(ranged, local: local), state: state, sources: sources)
        let showContent = context.device.showContent
        var ids: [String: String] = [:]
        for offset in 0 ..< CalendarSnapshot.dayCount {
            let day = CalendarDates.addDays(today, offset)
            let left = JournalDayScheduleItems.on(day, in: visible).filter {
                !CalendarSnapshot.Item($0, showContent: false).hasEnded(at: context.now)
            }
            let agenda = left.prefix(Self.idLimit)
            for item in agenda where ids[item.projectionId] == nil {
                let id = showContent || !item.projectionId.hasPrefix("note:")
                    ? item.projectionId : "\(CalendarSnapshot.standInPrefix)\(ids.count)"
                ids[item.projectionId] = id
                file.items[id] = CalendarSnapshot.Item(item, showContent: showContent)
            }
            file.days.append(CalendarSnapshot.Day(
                date: day, items: agenda.compactMap { ids[$0.projectionId] }, startAt: CalendarDates.start(of: day),
                count: left.count, coveredUntil: left.dropFirst(Self.idLimit).map(\.startDate).min()
            ))
        }
        file.marks = Self.marks(from: month, to: CalendarDates.addMonths(month, 2), in: visible)
        return file
    }

    /// Each day in `[first, end)` the agenda's rule lists items on, with
    /// how many.
    static func marks(from first: String, to end: String, in items: [CalendarItem]) -> [String: Int] {
        var marks: [String: Int] = [:]
        var day = first
        while day < end {
            let count = JournalDayScheduleItems.on(day, in: items).count
            if count > 0 { marks[day] = count }
            day = CalendarDates.addDays(day, 1)
        }
        return marks
    }
}

private extension CalendarSnapshot.Item {
    init(_ item: CalendarItem, showContent: Bool) {
        self.init(
            title: showContent ? item.title : nil,
            startAt: item.startDate,
            endAt: item.endDate,
            isAllDay: item.isAllDay,
            color: item.displayColor,
            kind: item.visualType
        )
    }
}
