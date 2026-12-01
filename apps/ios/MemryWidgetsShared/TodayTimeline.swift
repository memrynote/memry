import Foundation
import WidgetKit

// #4931. The Today widget's timeline. The widget adds no file and no rule:
// each entry is the Tasks widget's Today entry, the Up Next entry, the Inbox
// entry and the Journal entry at the same date, so every row and number is
// the one those widgets show, and each part keeps its own state. A part whose
// file is missing or stale says so in its place; the others draw on.
// Entries fall at the boundaries of the parts' timelines (the days of
// `tasks.json`, the day starts, event starts and ends and `staleAt` of
// `calendar.json`, the days of `journal.json`, the `staleAt` of
// `inbox.json`), the movable ones held five minutes apart. The extension
// renders every entry inside one `getTimeline` budget, and a large Today
// entry costs about four module widgets, so a timeline holds at most
// `entryLimit` of them and asks for the rest when it ends. A pure function of
// the files, the date and the time zone, so a test pins all of them. The kind
// is stored by iOS for every placed widget and never changes.

extension WidgetKind {
    static let today = "memry.today"
}

/// The snapshot files the widget composes, each read once per timeline.
struct TodayFiles {
    var tasks: SnapshotRead<TasksSnapshot>
    var calendar: SnapshotRead<CalendarSnapshot>
    var inbox: SnapshotRead<InboxSnapshot>
    var journal: SnapshotRead<JournalSnapshot>

    static func read(from store: WidgetSnapshotStore = .shared) -> TodayFiles {
        TodayFiles(
            tasks: store.read(TasksSnapshot.self), calendar: store.read(CalendarSnapshot.self),
            inbox: store.read(InboxSnapshot.self), journal: store.read(JournalSnapshot.self)
        )
    }
}

/// One part of the widget, from its module widget's state.
enum TodayPart<Value> {
    /// The module is turned off: the part is not drawn.
    case off
    /// The file is missing, unreadable, of another vault or stale: "Open
    /// Memry to update" in the part's place.
    case update
    case content(Value)

    init(_ state: WidgetState<Value>) {
        switch state {
        case let .content(value): self = .content(value)
        case .moduleOff: self = .off
        case .empty, .noSnapshot, .stale: self = .update
        }
    }

    var isOn: Bool {
        if case .off = self { return false }
        return true
    }

    var value: Value? {
        if case let .content(value) = self { value } else { nil }
    }
}

/// What one entry draws.
struct TodayPage {
    /// The day the header names: the calendar part's, else the journal
    /// part's, else the entry's local day. After a change of zone the
    /// events, their count and the streak keep the days their files were cut
    /// in, so the header names theirs.
    let today: String
    let vaultId: String
    let tasks: TodayPart<TasksPage>
    let events: TodayPart<UpNextPage>
    let inbox: TodayPart<InboxPage>
    let journal: TodayPart<JournalWidgetPage>

    /// The Today list's open tasks, as the Tasks widget counts them.
    var openTasks: Int? { tasks.value?.list.openCount }

    /// Today's items not over, as Up Next counts them.
    var eventsToday: Int? { events.value.map { page in page.days.first { $0.date == page.today }?.count ?? 0 } }

    /// The modules of the parts `family` draws that are turned off, when
    /// every one of them is.
    func modulesOff(_ family: WidgetFamily) -> [WidgetModule]? {
        let sections = !events.isOn && !tasks.isOn
        guard sections, family == .systemMedium || (!inbox.isOn && !journal.isOn) else { return nil }
        return family == .systemMedium ? [.calendar, .tasks] : [.calendar, .tasks, .inbox, .journal]
    }

    func url(_ destination: AppLink.Destination) -> URL {
        AppLink(destination: destination, vaultId: vaultId).url
    }
}

struct TodayEntry: TimelineEntry {
    let date: Date
    /// No `meta.json` this build reads: the widget's "Open Memry" state.
    let page: TodayPage?
    /// The higher of the Tasks and Up Next entries' scores.
    let relevance: TimelineEntryRelevance?
}

enum TodayTimeline {
    /// Most entries one timeline holds, well under Up Next's 120: a placed
    /// large tile drew blank once chronod's `getTimeline` watchdog fired.
    static let entryLimit = 48

    static func timeline(
        _ files: TodayFiles,
        meta: SnapshotRead<WidgetMeta>,
        now: Date,
        zone: TimeZone = .current
    ) -> Timeline<TodayEntry> {
        let first = entry(files, meta: meta, at: now, zone: zone)
        guard let page = first.page else { return Timeline(entries: [first], policy: .never) }
        let dates = boundaries(files, page: page, after: now, zone: zone)
        let later = dates.prefix(entryLimit - 1).map { entry(files, meta: meta, at: $0, zone: zone) }
        let policy: TimelineReloadPolicy = dates.count > entryLimit - 1 ? .atEnd : .never
        return Timeline(entries: [first] + later, policy: policy)
    }

    /// The entry for `date`: each part as its module widget draws it then.
    static func entry(
        _ files: TodayFiles,
        meta: SnapshotRead<WidgetMeta>,
        at date: Date,
        zone: TimeZone = .current
    ) -> TodayEntry {
        guard let vault = meta.value else {
            return TodayEntry(date: date, page: nil, relevance: TimelineEntryRelevance(score: 0))
        }
        let tasks = TasksTimeline.entry(.tab(.today), file: files.tasks, meta: meta, at: date, zone: zone)
        let upNext = UpNextTimeline.entry(file: files.calendar, meta: meta, at: date, zone: zone)
        let events = TodayPart(upNext.state)
        let journal = TodayPart(JournalTimeline.entry(file: files.journal, meta: meta, at: date, zone: zone).state)
        let page = TodayPage(
            today: events.value?.today ?? journal.value?.today ?? TaskDates.key(date, zone: zone),
            vaultId: vault.vaultId,
            tasks: TodayPart(tasks.state),
            events: events,
            inbox: TodayPart(InboxTimeline.entry(.all, file: files.inbox, meta: meta, at: date).state),
            journal: journal
        )
        let score = max(tasks.relevance?.score ?? 0, upNext.relevance?.score ?? 0)
        return TodayEntry(date: date, page: page, relevance: TimelineEntryRelevance(score: score))
    }

    /// Every date after `now` where a part may draw something else, sorted.
    /// A part that waits for the app adds none. Day starts and the dates a
    /// file turns stale never move; event starts and ends move to five
    /// minutes after the date before them.
    static func boundaries(_ files: TodayFiles, page: TodayPage, after now: Date, zone: TimeZone) -> [Date] {
        var fixed = Set<Date>()
        var movable: [Date] = []
        if page.tasks.value != nil, let days = files.tasks.value?.days {
            fixed.formUnion(TasksTimeline.midnights(after: now, days: days, zone: zone))
        }
        if page.events.value != nil, let calendar = files.calendar.value {
            fixed.formUnion(UpNextTimeline.fixedDates(calendar, zone: zone))
            movable = UpNextTimeline.boundaries(calendar, after: now, zone: zone)
        }
        // The journal's day starts and its end; its evenings change only the
        // Journal widget's relevance.
        if page.journal.value != nil, let journal = files.journal.value,
           let end = JournalTimeline.boundaries(journal, zone: zone).last {
            fixed.formUnion(journal.days.map(\.startAt) + [end])
        }
        if page.inbox.value != nil, let inbox = files.inbox.value {
            fixed.insert(inbox.staleAt)
        }
        let midnights = fixed.filter { $0 > now }.sorted()
        let dates = Set(midnights + movable.filter { $0 > now }).sorted()
        return UpNextTimeline.spaced(dates, keeping: midnights, after: now)
    }
}
