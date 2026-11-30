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

struct CalendarWidgetExporter: WidgetSnapshotExporter {
    let kinds = [WidgetKind.upNext]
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
        let start = CalendarDates.start(of: today)
        let end = CalendarDates.start(of: CalendarDates.addDays(today, CalendarSnapshot.dayCount))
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
        return file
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
