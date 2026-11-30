import Foundation
import WidgetKit

// #4925. The Up Next widget's timeline: one entry now, one at each start and
// each end of an item in `calendar.json` (and half an hour before each start,
// where relevance rises), and one at each local midnight the file covers,
// held at least five minutes apart; then a stale entry at the first midnight
// it does not cover. A pure function of the snapshot, the date and the time
// zone, so a test pins all three. The kind is stored by iOS for every placed
// widget and never changes.

extension WidgetKind {
    static let upNext = "memry.up-next"
}

/// One item on one day of the agenda.
struct UpNextRow: Equatable, Identifiable {
    let id: String
    /// The day that lists it, `YYYY-MM-DD`: a row opens the Calendar there.
    let day: String
    let item: CalendarSnapshot.Item

    /// Rows of the same item on two days stay apart in a list.
    var key: String { "\(day)|\(id)" }
}

/// The items of one day that are not over yet.
struct UpNextDay: Equatable {
    let date: String
    let rows: [UpNextRow]
}

/// What one entry draws.
struct UpNextPage: Equatable {
    /// The entry's date, against which items run or are over.
    let now: Date
    /// The entry's local day.
    let today: String
    /// From today on, each covered day with the items not over at `now`.
    let days: [UpNextDay]
    /// The first item not over: today's timed items before today's all-day
    /// ones, then the later days in order. Nil when no day holds one.
    let next: UpNextRow?
    let vaultId: String
    /// "Show Content in Widgets": off draws "Event" for every title.
    let showContent: Bool

    init(file: CalendarSnapshot, at date: Date, today: String, showContent: Bool) {
        now = date
        self.today = today
        vaultId = file.vaultId
        self.showContent = showContent
        let start = file.days.firstIndex { $0.date == today } ?? file.days.endIndex
        days = file.days[start...].map { day in
            UpNextDay(date: day.date, rows: day.items.compactMap { id in
                guard let item = file.items[id], !item.hasEnded(at: date) else { return nil }
                return UpNextRow(id: id, day: day.date, item: item)
            })
        }
        let todays = days.first { $0.date == today }?.rows ?? []
        let timedToday = todays.first { !$0.item.isAllDay }
        next = timedToday ?? days.lazy.flatMap(\.rows).first
    }

    /// Today's items not over, `next` among them when it is today's.
    var todayRows: [UpNextRow] { days.first { $0.date == today }?.rows ?? [] }

    /// Today's items besides `next`.
    var restOfToday: [UpNextRow] { todayRows.filter { $0.key != next?.key } }

    /// Nothing left in the days the file covers.
    var isEmpty: Bool { next == nil }

    /// `next` falls on a later day: today has nothing left.
    var todayIsEmpty: Bool { next.map { $0.day != today } ?? true }

    /// The calendar link for `next` or `row`.
    func url(_ row: UpNextRow?) -> URL {
        AppLink(destination: .calendar(date: row?.day ?? today, event: row?.id), vaultId: vaultId).url
    }
}

struct UpNextEntry: TimelineEntry {
    let date: Date
    let state: WidgetState<UpNextPage>

    /// Highest from half an hour before the next timed item starts until it
    /// ends, low for an all-day one, zero with nothing next.
    var relevance: TimelineEntryRelevance? {
        guard case let .content(page) = state, let next = page.next else { return TimelineEntryRelevance(score: 0) }
        if next.item.isAllDay { return TimelineEntryRelevance(score: 0.2) }
        let soon = next.item.startAt.addingTimeInterval(-UpNextTimeline.leadTime)
        return TimelineEntryRelevance(score: date >= soon ? 1 : 0.4)
    }
}

enum UpNextTimeline {
    /// The least time between two entries.
    static let spacing: TimeInterval = 5 * 60
    /// How long before a start relevance rises.
    static let leadTime: TimeInterval = 30 * 60
    /// Most entries one timeline holds; a longer one ends early and asks for
    /// the rest from the same file.
    static let entryLimit = 120

    static func timeline(
        file: SnapshotRead<CalendarSnapshot>,
        meta: SnapshotRead<WidgetMeta>,
        now: Date,
        zone: TimeZone = .current
    ) -> Timeline<UpNextEntry> {
        let first = entry(file: file, meta: meta, at: now, zone: zone)
        // Only content moves on; the other states wait for the app.
        guard case .content = first.state, let snapshot = file.value else {
            return Timeline(entries: [first], policy: .never)
        }
        let dates = spaced(boundaries(snapshot, after: now, zone: zone), after: now)
        let later = dates.prefix(entryLimit - 1).map { entry(file: file, meta: meta, at: $0, zone: zone) }
        return Timeline(entries: [first] + later, policy: dates.count > entryLimit - 1 ? .atEnd : .never)
    }

    /// The entry for `date`: the agenda of `date`'s local day from `date` on.
    static func entry(
        file: SnapshotRead<CalendarSnapshot>,
        meta: SnapshotRead<WidgetMeta>,
        at date: Date,
        zone: TimeZone = .current
    ) -> UpNextEntry {
        let today = TaskDates.key(date, zone: zone)
        let resolved = WidgetState<CalendarSnapshot>.resolve(
            file,
            meta: meta,
            module: .calendar,
            coversToday: { $0.day(today) != nil },
            // An empty agenda is content: it draws "No events" and still
            // links into this vault.
            isEmpty: { _ in false }
        )
        let state: WidgetState<UpNextPage>
        switch resolved {
        case let .content(file):
            state = .content(UpNextPage(
                file: file, at: date, today: today, showContent: meta.value?.showContent ?? false
            ))
        case .empty, .noSnapshot: state = .noSnapshot
        case .stale: state = .stale
        case let .moduleOff(module): state = .moduleOff(module)
        }
        return UpNextEntry(date: date, state: state)
    }

    /// Every date after `now` where an entry may draw something else, sorted,
    /// ending with the first midnight the file does not cover.
    static func boundaries(_ file: CalendarSnapshot, after now: Date, zone: TimeZone) -> [Date] {
        let midnights = midnights(after: now, covered: Set(file.days.map(\.date)), zone: zone)
        guard let staleAt = midnights.last else { return [] }
        var dates = Set(midnights)
        for item in file.items.values where !item.isAllDay {
            dates.insert(item.startAt.addingTimeInterval(-leadTime))
            dates.insert(item.startAt)
            if let end = item.endAt { dates.insert(end) }
        }
        return dates.filter { $0 > now && $0 <= staleAt }.sorted()
    }

    /// `dates` held `spacing` apart: a date too close to the one before moves
    /// to `spacing` after it, so its entry draws the moment it shows.
    static func spaced(_ dates: [Date], after now: Date) -> [Date] {
        var result: [Date] = []
        for date in dates {
            result.append(max(date, (result.last ?? now).addingTimeInterval(spacing)))
        }
        return result
    }

    /// The start of each local day after `now` that the file covers, then of
    /// the first one it does not. Each start is found from noon of `now`'s
    /// day, never from the previous start, so a daylight-saving change that
    /// skips midnight moves that day's start alone.
    static func midnights(after now: Date, covered: Set<String>, zone: TimeZone) -> [Date] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let noon = calendar.startOfDay(for: now).addingTimeInterval(12 * 3600)
        var result: [Date] = []
        for offset in 1 ... covered.count + 1 {
            guard let day = calendar.date(byAdding: .day, value: offset, to: noon) else { break }
            let start = calendar.startOfDay(for: day)
            result.append(start)
            if !covered.contains(TaskDates.key(start, zone: zone)) { break }
        }
        return result
    }
}
