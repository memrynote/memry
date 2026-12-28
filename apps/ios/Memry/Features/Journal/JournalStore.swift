import Foundation
import MemryCore
import Observation

// JP030. The one model every journal screen reads: the open day, the month
// and year a screen shows, the streak, the reminders of the open day and the
// journal settings.
//
// **All rules are the core's** (D4): which days count, a day's level and
// preview, the streak walk, month and year totals, template resolution. The
// store holds view state and asks `Journal` for every answer.
//
// **A day is created by its first write, never by a read** (D2). Every read
// here is a pure read; the writes go through `Journal` methods addressed by
// date, which create or revive the day in the same transaction.
//
// **Writes then sync.** A write is durable locally when the core answers; the
// store re-reads what the write touched and asks the vault for a debounced
// pull-then-push pass (`requestVaultSync`).
//
// Feature screens add operations in `JournalStore+<Feature>.swift`
// extensions built on ``perform(_:_:)`` and ``read(_:)``, so no two screens
// edit this file.

/// The note-page dependencies the day page composes (JP033): a day's body,
/// review comments, attachments and tables are read through the note reader
/// with the day's record id, and a note opened from a day uses the same set.
struct JournalVaultContext {
    let reader: any NotesReading
    let filler: (any VaultFilling)?
    let writer: (any NotesWriting)?
    let editor: (any BlockEditing)?
    let metadataWriter: (any NoteMetadataWriting)?
    let search: (any VaultSearching)?
    let noteTasks: (any NoteTaskWriting)?
    let linkIndexStore: VaultLinkIndexStore?

    init(
        reader: any NotesReading,
        filler: (any VaultFilling)?,
        writer: (any NotesWriting)?,
        editor: (any BlockEditing)?,
        metadataWriter: (any NoteMetadataWriting)?,
        search: (any VaultSearching)?,
        noteTasks: (any NoteTaskWriting)?,
        linkIndexStore: VaultLinkIndexStore? = nil
    ) {
        self.reader = reader
        self.filler = filler
        self.writer = writer
        self.editor = editor
        self.metadataWriter = metadataWriter
        self.search = search
        self.noteTasks = noteTasks
        self.linkIndexStore = linkIndexStore
    }
}

@MainActor
@Observable
final class JournalStore {
    // MARK: Data

    /// Days read so far, by date. `.some(nil)` is "read, and no entry".
    private(set) var days: [String: JournalDayRecord?] = [:]
    /// The month screens show, by `YYYY-MM`.
    private(set) var months: [String: JournalMonthRecord] = [:]
    /// The year screens show, by year.
    private(set) var years: [Int64: JournalYearRecord] = [:]
    private(set) var streak: JournalStreakRecord?
    /// The open day's reminders, by date.
    private(set) var reminders: [String: [JournalReminder]] = [:]
    private(set) var settings: JournalSettingsRecord?
    /// Bumped after every write or sync, so a screen holding its own copy
    /// (the day page's body) knows to re-read.
    private(set) var generation = 0
    /// Bumped once per finished sync pass. A body edited on another device
    /// moves no record, so the pass pulls no body for it; the shown day
    /// pulls its own on this signal (JP040 external updates).
    private(set) var syncPasses = 0

    // MARK: Active-window leases & freshness stamps

    @ObservationIgnored var activeDayLeases: [UUID: Set<String>] = [:]
    @ObservationIgnored var activeMonthLeases: [UUID: Set<String>] = [:]
    @ObservationIgnored var activeYearLeases: [UUID: Set<Int64>] = [:]
    @ObservationIgnored var activeReminderLeases: [UUID: Set<String>] = [:]
    @ObservationIgnored var lastLoadedDay: String?
    @ObservationIgnored var lastLoadedMonth: String?
    @ObservationIgnored var lastLoadedYear: Int64?
    @ObservationIgnored var lastLoadedReminder: String?
    @ObservationIgnored private var monthStamps: [String: (generation: Int, today: String)] = [:]
    @ObservationIgnored private var yearStamps: [Int64: (generation: Int, today: String)] = [:]
    @ObservationIgnored var writeSequence = 0

    // MARK: State

    private(set) var failure: UserFacingError?
    /// A short confirmation a screen shows (e.g. "Reminder set").
    var toast: String?
    /// Free-form state a feature block keeps between screens.
    var scratch: [String: String] = [:]

    // MARK: Dependencies

    let core: any JournalProtocol
    let clock: JournalClock
    let vaultId: String
    private let executor: CoreExecutor
    /// The vault's debounced sync request. Set by the tab; `nil` in tests.
    var requestSync: (@MainActor () -> Void)?
    /// The note page's readers and writers over this vault. Set by the tab;
    /// `nil` in tests that do not render a page.
    @ObservationIgnored var context: JournalVaultContext?

    init(core: any JournalProtocol, clock: JournalClock, vaultId: String, executor: CoreExecutor = .shared) {
        self.core = core
        self.clock = clock
        self.vaultId = vaultId
        self.executor = executor
    }

    var today: String { clock.today }

    // MARK: Reading

    /// Reads one day. Never writes.
    @discardableResult
    func loadDay(_ date: String) async -> JournalDayRecord? {
        let core = core
        do {
            let day = try await executor.run { try core.day(date: date) }
            days[date] = .some(day)
            lastLoadedDay = date
            return day
        } catch {
            guard !Task.isCancelled else { return nil }
            report(error)
            return nil
        }
    }

    /// The cached day, `nil` when it has not been read yet or has no entry.
    func cachedDay(_ date: String) -> JournalDayRecord? {
        days[date] ?? nil
    }

    /// Whether `date` has been read (with or without an entry).
    func hasRead(_ date: String) -> Bool {
        days[date] != nil
    }

    /// Reads a month (1-12), newest day first.
    @discardableResult
    func loadMonth(year: Int, month: Int) async -> JournalMonthRecord? {
        let core = core
        let today = today
        let stampGeneration = generation
        do {
            let record = try await executor.run {
                try core.month(year: Int64(year), month: UInt32(month), today: today)
            }
            let key = Self.monthKey(year: year, month: month)
            months[key] = record
            monthStamps[key] = (stampGeneration, today)
            lastLoadedMonth = key
            streak = record.streak
            return record
        } catch {
            guard !Task.isCancelled else { return nil }
            report(error)
            return nil
        }
    }

    /// Reads a month only if it is absent or stale for the current generation/day,
    /// avoiding a duplicate `.task(id: reloadKey)` query right after `refresh()`
    /// or `afterWrite()` already refreshed it.
    @discardableResult
    func loadMonthIfNeeded(year: Int, month: Int) async -> JournalMonthRecord? {
        let key = Self.monthKey(year: year, month: month)
        if let cached = months[key],
           let stamp = monthStamps[key],
           stamp.generation == generation,
           stamp.today == today {
            return cached
        }
        return await loadMonth(year: year, month: month)
    }

    /// Reads a year's twelve cards and totals.
    @discardableResult
    func loadYear(_ year: Int) async -> JournalYearRecord? {
        let core = core
        let today = today
        let stampGeneration = generation
        do {
            let record = try await executor.run { try core.year(year: Int64(year), today: today) }
            let key = Int64(year)
            years[key] = record
            yearStamps[key] = (stampGeneration, today)
            lastLoadedYear = key
            streak = record.streak
            return record
        } catch {
            guard !Task.isCancelled else { return nil }
            report(error)
            return nil
        }
    }

    /// Reads a year only if absent or stale for the current generation/day.
    @discardableResult
    func loadYearIfNeeded(_ year: Int) async -> JournalYearRecord? {
        let key = Int64(year)
        if let cached = years[key],
           let stamp = yearStamps[key],
           stamp.generation == generation,
           stamp.today == today {
            return cached
        }
        return await loadYear(year)
    }

    /// The streak counted from the local today (D3).
    func loadStreak() async {
        let core = core
        let today = today
        streak = await read { _ in try core.streak(today: today) }
    }

    /// The day's reminders, every status, by time.
    func loadReminders(_ date: String) async {
        let core = core
        if let list = await read({ _ in try core.reminders(date: date) }) {
            reminders[date] = list
            lastLoadedReminder = date
        }
    }

    /// The synced journal template settings.
    func loadSettings() async {
        let core = core
        settings = await read { _ in try core.settings() }
    }

    func month(year: Int, month: Int) -> JournalMonthRecord? {
        months[Self.monthKey(year: year, month: month)]
    }

    static func monthKey(year: Int, month: Int) -> String {
        String(format: "%04d-%02d", year, month)
    }

    func bumpGeneration() {
        generation += 1
    }

    func applyRefreshBatch(_ batch: JournalRefreshBatch, keeping targets: JournalRefreshTargets, today: String) {
        evictInactive(keeping: targets)
        for (date, record) in batch.days where targets.days.contains(date) { days[date] = record }
        for (key, record) in batch.months where targets.months.contains(key) { months[key] = record }
        for (year, record) in batch.years where targets.years.contains(year) { years[year] = record }
        for (date, list) in batch.reminders where targets.reminders.contains(date) { reminders[date] = list }
        if let streak = batch.streak { self.streak = streak }
        if let settings = batch.settings { self.settings = settings }

        generation += 1
        for key in batch.months.keys where targets.months.contains(key) {
            monthStamps[key] = (generation, today)
        }
        for year in batch.years.keys where targets.years.contains(year) {
            yearStamps[year] = (generation, today)
        }
        if let error = batch.firstError { report(error) }
    }

    func evictInactive(keeping targets: JournalRefreshTargets) {
        for key in Array(days.keys) where !targets.days.contains(key) { days.removeValue(forKey: key) }
        for key in Array(months.keys) where !targets.months.contains(key) {
            months.removeValue(forKey: key)
            monthStamps.removeValue(forKey: key)
        }
        for key in Array(years.keys) where !targets.years.contains(key) {
            years.removeValue(forKey: key)
            yearStamps.removeValue(forKey: key)
        }
        for key in Array(reminders.keys) where !targets.reminders.contains(key) { reminders.removeValue(forKey: key) }
    }

    /// A sync pass finished: invalidate shared note links, re-read active keys,
    /// and tell the shown day.
    func syncFinished() async {
        context?.linkIndexStore?.invalidate()
        await refresh()
        syncPasses += 1
    }

    // MARK: Writing

    /// Runs one core write, re-reads `date` and its month, then syncs.
    @discardableResult
    func perform<T: Sendable>(
        date: String?,
        _ work: @escaping @Sendable (any JournalProtocol) throws -> T
    ) async -> T? {
        let core = core
        do {
            let value = try await executor.run { try work(core) }
            writeSequence += 1
            failure = nil
            var refreshed: (month: String?, year: Int64?) = (nil, nil)
            if let date { refreshed = await afterWrite(date) }
            generation += 1
            if let monthKey = refreshed.month, let stamp = monthStamps[monthKey] {
                monthStamps[monthKey] = (generation, stamp.today)
            }
            if let yearKey = refreshed.year, let stamp = yearStamps[yearKey] {
                yearStamps[yearKey] = (generation, stamp.today)
            }
            requestSync?()
            return value
        } catch {
            report(error)
            return nil
        }
    }

    /// Runs `work` on the core queue; the caller handles a failure.
    func attempt<T: Sendable>(_ work: @escaping @Sendable (any JournalProtocol) throws -> T) async throws -> T {
        let core = core
        return try await executor.run { try work(core) }
    }

    /// Reads without syncing; a failure is reported and answers `nil`.
    func read<T: Sendable>(_ work: @escaping @Sendable (any JournalProtocol) throws -> T) async -> T? {
        let core = core
        do {
            return try await executor.run { try work(core) }
        } catch {
            guard !Task.isCancelled else { return nil }
            report(error)
            return nil
        }
    }

    /// What a write to `date` changes on screen: the day, its month, its year
    /// and the streak, when those were being shown.
    private func afterWrite(_ date: String) async -> (month: String?, year: Int64?) {
        await loadDay(date)
        let (year, month) = JournalDates.yearMonth(date)
        let monthKey = Self.monthKey(year: year, month: month)
        var refreshedMonth: String?
        if months[monthKey] != nil, await loadMonth(year: year, month: month) != nil {
            refreshedMonth = monthKey
        }
        var refreshedYear: Int64?
        if years[Int64(year)] != nil, await loadYear(year) != nil {
            refreshedYear = Int64(year)
        }
        if reminders[date] != nil { await loadReminders(date) }
        return (refreshedMonth, refreshedYear)
    }

    // MARK: Errors

    func report(_ error: any Error) {
        let mapped = ErrorMapping.userFacing(error)
        Log.core.error("a journal operation failed", .code(mapped.code))
        if mapped.isUserVisible { failure = mapped }
    }

    func clearFailure() { failure = nil }
}
