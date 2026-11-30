import Foundation
import WidgetKit

// #4927. The Journal widget's timeline: one entry now, one at the start of
// each day of `journal.json` and one at 18:00 of each of its days without an
// entry, where relevance rises, then the stale entry where its last day ends.
// The days are the ones the app cut, in the time zone it wrote in, so a
// change of zone before the app writes again moves no entry to another day.
// A pure function of the snapshot, the date and the time zone, so a test pins
// all three. The kind is stored by iOS for every placed widget and never
// changes.

extension WidgetKind {
    static let journal = "memry.journal"
}

/// What today's line says.
enum JournalTodayState: Equatable {
    /// Today has text: its preview, or nil where the preview is hidden or
    /// holds no text.
    case written(preview: String?)
    /// Today's entry has not reached this device (`JournalCopy.notOnThisPhone`).
    case notPulled
    /// Nothing written today: the editor's placeholder.
    case unwritten

    /// After the Month row (`JournalMonthRowState`): a body that is not on
    /// this device says so first; an empty body is no entry. A present body
    /// whose preview is hidden says "Written today", also when the file was
    /// written before the content switch went off.
    init(_ entry: JournalSnapshot.Entry?, showContent: Bool) {
        switch entry?.body {
        case nil, .empty: self = .unwritten
        case .notPulled: self = .notPulled
        case .present:
            let preview = entry?.preview.flatMap { $0.isEmpty ? nil : $0 }
            self = .written(preview: showContent ? preview : nil)
        }
    }

    var text: String {
        switch self {
        case let .written(preview): preview ?? JournalWidgetCopy.writtenToday
        case .notPulled: JournalCopy.notOnThisPhone
        case .unwritten: JournalCopy.placeholderToday
        }
    }

    /// Whether the line is vault text.
    var isPreview: Bool {
        if case .written(preview: .some) = self { return true }
        return false
    }
}

/// What one entry draws.
struct JournalWidgetPage: Equatable {
    /// The entry's local day.
    let today: String
    /// The core's streak with `today` as today, and the longest.
    let streak: Int
    let longest: Int
    let entries: [String: JournalSnapshot.Entry]
    let vaultId: String
    let showContent: Bool
    let weekStartsOn: Int

    var todayState: JournalTodayState {
        JournalTodayState(entries[today], showContent: showContent)
    }

    /// The seven days ending today, oldest first.
    var week: [String] {
        (-6 ... 0).map { CalendarDates.addDays(today, $0) }
    }

    /// Today's month in whole weeks, as the Month widget lays it out.
    var grid: [String] {
        CalendarDates.monthGrid(today, weekStartsOn: weekStartsOn)
    }

    /// The core's activity level of `day`; 0 without an entry.
    func level(_ day: String) -> Int {
        entries[day]?.level ?? 0
    }

    /// The journal on `day`; nil opens today.
    func url(_ day: String?) -> URL {
        AppLink(destination: day.map { .journalDay(date: $0) } ?? .journalToday, vaultId: vaultId).url
    }
}

struct JournalWidgetEntry: TimelineEntry {
    let date: Date
    let state: WidgetState<JournalWidgetPage>
    /// High from 18:00 on a day without an entry.
    var relevance: TimelineEntryRelevance?
}

enum JournalTimeline {
    /// The local hour from which a day without an entry rises in a Smart Stack.
    static let eveningHour = 18

    static func timeline(
        file: SnapshotRead<JournalSnapshot>,
        meta: SnapshotRead<WidgetMeta>,
        now: Date,
        zone: TimeZone = .current
    ) -> Timeline<JournalWidgetEntry> {
        let first = entry(file: file, meta: meta, at: now, zone: zone)
        // Only content moves on; the other states wait for the app.
        guard case .content = first.state, let snapshot = file.value else {
            return Timeline(entries: [first], policy: .never)
        }
        let later = boundaries(snapshot, zone: zone).filter { $0 > now }
        return Timeline(
            entries: [first] + later.map { entry(file: file, meta: meta, at: $0, zone: zone) }, policy: .never
        )
    }

    /// The entry for `date`: the file's day that holds it, or stale outside
    /// the file's days.
    static func entry(
        file: SnapshotRead<JournalSnapshot>,
        meta: SnapshotRead<WidgetMeta>,
        at date: Date,
        zone: TimeZone = .current
    ) -> JournalWidgetEntry {
        let resolved = WidgetState<JournalSnapshot>.resolve(
            file, meta: meta, module: .journal,
            coversToday: { day(holding: date, in: $0, zone: zone) != nil }, isEmpty: { _ in false }
        )
        guard case let .content(snapshot) = resolved, let meta = meta.value,
              let day = day(holding: date, in: snapshot, zone: zone)
        else {
            return JournalWidgetEntry(date: date, state: resolved.page, relevance: TimelineEntryRelevance(score: 0))
        }
        let page = JournalWidgetPage(
            today: day.date, streak: day.streak, longest: day.longest, entries: snapshot.entries,
            vaultId: snapshot.vaultId, showContent: meta.showContent, weekStartsOn: meta.calendarWeekStartsOn
        )
        let evening = page.todayState == .unwritten && date >= self.evening(of: day, zone: zone)
        return JournalWidgetEntry(
            date: date, state: .content(page), relevance: TimelineEntryRelevance(score: evening ? 1 : 0)
        )
    }

    /// Where each day starts and its evening when it has no entry, then
    /// where the last day ends, sorted.
    static func boundaries(_ file: JournalSnapshot, zone: TimeZone) -> [Date] {
        guard let end = end(of: file, zone: zone) else { return [] }
        let starts = file.days.map(\.startAt)
        let evenings = file.days.filter { JournalTodayState(file.entries[$0.date], showContent: true) == .unwritten }
            .map { evening(of: $0, zone: zone) }
        return Set(starts + evenings + [end]).sorted()
    }

    /// The day whose span holds `date`: from its start to the next day's,
    /// the last one to a day after its start in `zone`.
    static func day(holding date: Date, in file: JournalSnapshot, zone: TimeZone) -> JournalSnapshot.Day? {
        guard let end = end(of: file, zone: zone), date < end else { return nil }
        return file.days.last { $0.startAt <= date }
    }

    private static func end(of file: JournalSnapshot, zone: TimeZone) -> Date? {
        file.days.last.flatMap { calendar(zone).date(byAdding: .day, value: 1, to: $0.startAt) }
    }

    private static func evening(of day: JournalSnapshot.Day, zone: TimeZone) -> Date {
        calendar(zone).date(bySettingHour: eveningHour, minute: 0, second: 0, of: day.startAt) ?? day.startAt
    }

    private static func calendar(_ zone: TimeZone) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar
    }
}

private extension WidgetState<JournalSnapshot> {
    /// The same state without the file, for every case but content.
    var page: WidgetState<JournalWidgetPage> {
        switch self {
        case .content, .noSnapshot: .noSnapshot
        case .empty: .empty
        case .stale: .stale
        case let .moduleOff(module): .moduleOff(module)
        }
    }
}
