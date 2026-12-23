import Foundation
import WidgetKit

// #4925. The Up Next widget's timeline: one entry now, one at each start and
// each end of an item in `calendar.json` (and half an hour before each start,
// where relevance rises), held at least five minutes apart, and one at the
// start of each day of the file, never moved; then a stale entry where its
// last day ends, or sooner where a day that left items out stops telling
// what comes next (`staleAt`). The days are the ones the app cut, in the time zone it
// wrote in, so a change of zone before the app writes again moves no item to
// another day. A pure function of the snapshot, the date and the time zone,
// so a test pins all three. The kind is stored by iOS for every placed widget
// and never changes.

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
    /// The first of them, as many as a family draws.
    let rows: [UpNextRow]
    /// How many there are.
    let count: Int
}

/// What one entry draws.
struct UpNextPage: Equatable {
    /// The entry's date, against which items run or are over.
    let now: Date
    /// The entry's local day.
    let today: String
    /// From today on, each covered day with the items not over at `now`:
    /// today's first `rowLimit`, and `rowLimit` between the later days.
    let days: [UpNextDay]
    /// The first item not over: today's timed item that starts first, else
    /// today's all-day ones, else a stay begun on an earlier day; then the
    /// later days in order. Nil when no day holds one.
    let next: UpNextRow?
    let vaultId: String
    /// "Show Content in Widgets": off draws "Event" for every title, even
    /// one a file written before the switch went off still holds.
    let showContent: Bool

    /// Most rows any family draws from one column of days.
    static let rowLimit = 12

    /// `zone` cuts the days of a file that holds no day starts.
    init(file: CalendarSnapshot, at date: Date, today: String, showContent: Bool, zone: TimeZone = .current) {
        now = date
        self.today = today
        vaultId = file.vaultId
        self.showContent = showContent
        let start = file.days.firstIndex { $0.date == today } ?? file.days.endIndex
        let bounds = UpNextTimeline.dayBounds(file, zone: zone)
        let todayStart = start < bounds.count ? bounds[start] : nil
        let all = file.days[start...].map { day in
            let rows = day.items.compactMap { id -> UpNextRow? in
                guard var item = file.items[id], !item.hasEnded(at: date) else { return nil }
                if !showContent { item.title = nil }
                return UpNextRow(id: id, day: day.date, item: item)
            }
            // Items past the ones the file lists are later ones, not over.
            return (date: day.date, rows: rows, count: rows.count + max(0, (day.count ?? 0) - day.items.count))
        }
        next = all.lazy.compactMap {
            Self.first($0.rows, todayStart: $0.date == today ? todayStart ?? .distantPast : nil)
        }.first
        var later = Self.rowLimit
        days = all.map { day in
            let kept = day.date == today ? Self.rowLimit : min(later, day.rows.count)
            if day.date != today { later -= kept }
            return UpNextDay(date: day.date, rows: Array(day.rows.prefix(kept)), count: day.count)
        }
    }

    /// A day's first item; `todayStart` is where today starts, nil on a
    /// later day. The day lists an item running past midnight first, so
    /// today's is the timed one that starts first, else an all-day one. A
    /// timed item begun on an earlier day that lasts over a day, a hotel
    /// stay, comes only after those; one that lasts a day at most, a flight
    /// overnight, does not. A later day's is its first all-day item, else
    /// its first timed. The Live Activity picks its event from today's
    /// timed events with this rule too (`EventActivityRules`).
    static func first(_ rows: [UpNextRow], todayStart: Date?) -> UpNextRow? {
        let timed = rows.filter { !$0.item.isAllDay }
        let earliest = { (rows: [UpNextRow]) in rows.min { $0.item.startAt < $1.item.startAt } }
        let allDay = rows.first { $0.item.isAllDay }
        guard let todayStart else { return allDay ?? earliest(timed) }
        let isStay = { (row: UpNextRow) in row.item.isStay(on: todayStart) }
        return earliest(timed.filter { !isStay($0) }) ?? allDay ?? earliest(timed.filter(isStay))
    }

    /// Today's items not over, `next` among them when it is today's.
    var todayRows: [UpNextRow] { days.first { $0.date == today }?.rows ?? [] }

    /// `day`'s items not over, `next` first when it falls on `day`, then
    /// the rest in the day view's order. Up Next's medium draws `next` and
    /// the rest of its day from it, Today's medium the first two of today.
    func nextFirst(on day: String) -> [UpNextRow] {
        let rows = days.first { $0.date == day }?.rows ?? []
        guard let next, next.day == day else { return rows }
        return [next] + rows.filter { $0.key != next.key }
    }

    /// Today's first `limit` items not over: `nextFirst` puts `next` ahead
    /// of the rest when it is today's, so a short list never hides it.
    func todayRows(limit: Int, nextFirst: Bool) -> [UpNextRow] {
        Array((nextFirst ? self.nextFirst(on: today) : todayRows).prefix(limit))
    }

    /// Today's items besides `next`.
    var restOfToday: [UpNextRow] { todayRows.filter { $0.key != next?.key } }

    /// How many items today has besides `next`, past the rows kept too.
    var restOfTodayCount: Int {
        (days.first { $0.date == today }?.count ?? 0) - (next?.day == today ? 1 : 0)
    }

    /// Nothing left in the days the file covers.
    var isEmpty: Bool { next == nil }

    /// `next` falls on a later day: today has nothing left.
    var todayIsEmpty: Bool { next.map { $0.day != today } ?? true }

    /// The calendar link for `next` or `row`: its day alone for an item the
    /// file names by a stand-in id.
    func url(_ row: UpNextRow?) -> URL {
        let event = row.flatMap { CalendarSnapshot.isStandIn($0.id) ? nil : $0.id }
        return AppLink(destination: .calendar(date: row?.day ?? today, event: event), vaultId: vaultId).url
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
        let midnights = fixedDates(snapshot, zone: zone).filter { $0 > now }
        let dates = spaced(boundaries(snapshot, after: now, zone: zone), keeping: midnights, after: now)
        let later = dates.prefix(entryLimit - 1).map { entry(file: file, meta: meta, at: $0, zone: zone) }
        return Timeline(entries: [first] + later, policy: dates.count > entryLimit - 1 ? .atEnd : .never)
    }

    /// The entry for `date`: the agenda of the file's day that holds `date`,
    /// from `date` on. Stale before the file's days and from `staleAt` on.
    static func entry(
        file: SnapshotRead<CalendarSnapshot>,
        meta: SnapshotRead<WidgetMeta>,
        at date: Date,
        zone: TimeZone = .current
    ) -> UpNextEntry {
        let today = file.value.flatMap { day(holding: date, in: $0, zone: zone) }
        let resolved = WidgetState<CalendarSnapshot>.resolve(
            file,
            meta: meta,
            module: .calendar,
            coversToday: { _ in today != nil },
            // An empty agenda is content: it draws "No events" and still
            // links into this vault.
            isEmpty: { _ in false }
        )
        let state: WidgetState<UpNextPage>
        switch resolved {
        case let .content(file):
            state = .content(UpNextPage(
                file: file, at: date, today: today ?? TaskDates.key(date, zone: zone),
                showContent: meta.value?.showContent ?? false, zone: zone
            ))
        case .empty, .noSnapshot: state = .noSnapshot
        case .stale: state = .stale
        case let .moduleOff(module): state = .moduleOff(module)
        }
        return UpNextEntry(date: date, state: state)
    }

    /// Every date after `now` where an entry may draw something else, sorted,
    /// ending at `staleAt`.
    static func boundaries(_ file: CalendarSnapshot, after now: Date, zone: TimeZone) -> [Date] {
        let midnights = fixedDates(file, zone: zone).filter { $0 > now }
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
    /// to `spacing` after it, so its entry draws the moment it shows. A date
    /// in `midnights` never moves, and one moved onto or past the next of
    /// them is dropped: the midnight's entry draws what it would have.
    static func spaced(_ dates: [Date], keeping midnights: [Date], after now: Date) -> [Date] {
        let fixed = Set(midnights)
        var result: [Date] = []
        for date in dates {
            if fixed.contains(date) {
                result.append(date)
                continue
            }
            let moved = max(date, (result.last ?? now).addingTimeInterval(spacing))
            if let midnight = midnights.first(where: { $0 > date }), moved >= midnight { continue }
            result.append(moved)
        }
        return result
    }

    /// The file's day that holds `date`, nil before its days and from
    /// `staleAt` on.
    static func day(holding date: Date, in file: CalendarSnapshot, zone: TimeZone) -> String? {
        let bounds = dayBounds(file, zone: zone)
        guard let staleAt = staleAt(file, zone: zone), date < staleAt,
              let index = file.days.indices.last(where: { $0 < bounds.count && bounds[$0] <= date }),
              index + 1 < bounds.count, date < bounds[index + 1] else { return nil }
        return file.days[index].date
    }

    /// Where the file stops telling the agenda: where its last day ends, or
    /// sooner on a day that left items out. Such a day lists every item
    /// starting before its `coveredUntil`; from there one left out may run
    /// or be over, and once the timed items it lists are over the next is
    /// one left out, so neither the count nor Next is known. Nil when the
    /// days do not read.
    static func staleAt(_ file: CalendarSnapshot, zone: TimeZone) -> Date? {
        let bounds = dayBounds(file, zone: zone)
        guard let end = bounds.last else { return nil }
        return zip(file.days, bounds).reduce(end) { staleAt, pair in
            let (day, start) = pair
            guard let coveredUntil = day.coveredUntil else { return staleAt }
            let listedEnd = day.items.compactMap { file.items[$0] }
                .filter { !$0.isAllDay && !$0.isStay(on: start) }
                .map { $0.endAt ?? $0.startAt }.max() ?? start
            return min(staleAt, coveredUntil, listedEnd)
        }
    }

    /// The dates no entry moves off: where each day starts before `staleAt`,
    /// then `staleAt`.
    static func fixedDates(_ file: CalendarSnapshot, zone: TimeZone) -> [Date] {
        guard let staleAt = staleAt(file, zone: zone) else { return [] }
        return dayBounds(file, zone: zone).filter { $0 < staleAt } + [staleAt]
    }

    /// Where each of the file's days starts, then where its last day ends.
    /// A day starts where the app cut it; a file of a build before that holds
    /// no start, and its days start at their midnights in `zone`, each found
    /// from the day's noon so a daylight-saving change that skips midnight
    /// moves that day's start alone. The last day ends a day after its start
    /// in `zone`. Empty when a day's date does not read.
    static func dayBounds(_ file: CalendarSnapshot, zone: TimeZone) -> [Date] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        func noon(_ key: String) -> Date? {
            let parts = key.split(separator: "-").compactMap { Int($0) }
            guard parts.count == 3 else { return nil }
            return calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12))
        }
        var bounds: [Date] = []
        for day in file.days {
            guard let start = day.startAt ?? noon(day.date).map(calendar.startOfDay) else { return [] }
            bounds.append(start)
        }
        guard let last = file.days.last,
              let end = last.startAt.flatMap({ calendar.date(byAdding: .day, value: 1, to: $0) })
              ?? noon(last.date).flatMap({ calendar.date(byAdding: .day, value: 1, to: $0) }).map(calendar.startOfDay)
        else { return [] }
        return bounds + [end]
    }
}
