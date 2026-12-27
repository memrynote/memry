import Foundation
import MemryCore

// Active-window lease tracking and single-batch refresh, split from
// `JournalStore.swift` so off-screen history is evicted instead of serially
// re-read on every sync pass.

struct JournalRefreshBatch: Sendable {
    var days: [String: JournalDayRecord?] = [:]
    var months: [String: JournalMonthRecord] = [:]
    var years: [Int64: JournalYearRecord] = [:]
    var reminders: [String: [JournalReminder]] = [:]
    var streak: JournalStreakRecord?
    var settings: JournalSettingsRecord?
    var firstError: (any Error)?
}

struct JournalRefreshTargets {
    let days: Set<String>
    let months: Set<String>
    let years: Set<Int64>
    let reminders: Set<String>

    var isEmpty: Bool {
        days.isEmpty && months.isEmpty && years.isEmpty && reminders.isEmpty
    }
}

extension JournalStore {
    // MARK: Active-window registration

    func setActiveDays(_ dates: Set<String>, owner: UUID) {
        if dates.isEmpty { activeDayLeases.removeValue(forKey: owner) } else { activeDayLeases[owner] = dates }
    }

    func releaseActiveDays(owner: UUID) { activeDayLeases.removeValue(forKey: owner) }

    func setActiveMonths(_ keys: Set<String>, owner: UUID) {
        if keys.isEmpty { activeMonthLeases.removeValue(forKey: owner) } else { activeMonthLeases[owner] = keys }
    }

    func releaseActiveMonths(owner: UUID) { activeMonthLeases.removeValue(forKey: owner) }

    func setActiveYears(_ years: Set<Int64>, owner: UUID) {
        if years.isEmpty { activeYearLeases.removeValue(forKey: owner) } else { activeYearLeases[owner] = years }
    }

    func releaseActiveYears(owner: UUID) { activeYearLeases.removeValue(forKey: owner) }

    func setActiveReminders(_ dates: Set<String>, owner: UUID) {
        if dates.isEmpty { activeReminderLeases.removeValue(forKey: owner) } else { activeReminderLeases[owner] = dates }
    }

    func releaseActiveReminders(owner: UUID) { activeReminderLeases.removeValue(forKey: owner) }

    func activeRefreshTargets() -> JournalRefreshTargets {
        let hasLeases = !activeDayLeases.isEmpty || !activeMonthLeases.isEmpty
            || !activeYearLeases.isEmpty || !activeReminderLeases.isEmpty
        if hasLeases {
            return JournalRefreshTargets(
                days: activeDayLeases.values.reduce(into: Set<String>()) { $0.formUnion($1) },
                months: activeMonthLeases.values.reduce(into: Set<String>()) { $0.formUnion($1) },
                years: activeYearLeases.values.reduce(into: Set<Int64>()) { $0.formUnion($1) },
                reminders: activeReminderLeases.values.reduce(into: Set<String>()) { $0.formUnion($1) }
            )
        }
        return JournalRefreshTargets(
            days: lastLoadedDay.flatMap { days[$0] != nil ? [$0] : nil } ?? [],
            months: lastLoadedMonth.flatMap { months[$0] != nil ? [$0] : nil } ?? [],
            years: lastLoadedYear.flatMap { years[$0] != nil ? [$0] : nil } ?? [],
            reminders: lastLoadedReminder.flatMap { reminders[$0] != nil ? [$0] : nil } ?? []
        )
    }

    /// Re-reads only the active visible keys in one core-queue batch and evicts
    /// off-screen cached keys so revisiting them reloads fresh data on demand.
    func refresh() async {
        await refresh(remainingRetries: 1)
    }

    private func refresh(remainingRetries: Int) async {
        let startWriteSequence = writeSequence
        let targets = activeRefreshTargets()
        let refreshSettings = settings != nil
        if targets.isEmpty, !refreshSettings {
            evictInactive(keeping: targets)
            bumpGeneration()
            return
        }
        let today = today
        let dayList = Array(targets.days)
        let monthList = Array(targets.months)
        let yearList = Array(targets.years)
        let reminderList = Array(targets.reminders)
        let batch: JournalRefreshBatch
        do {
            batch = try await attempt { core in
                var result = JournalRefreshBatch()
                for date in dayList {
                    do { result.days[date] = .some(try core.day(date: date)) } catch {
                        if result.firstError == nil { result.firstError = error }
                    }
                }
                for key in monthList {
                    let (year, month) = JournalDates.yearMonth(key + "-01")
                    do {
                        let record = try core.month(year: Int64(year), month: UInt32(month), today: today)
                        result.months[key] = record
                        result.streak = record.streak
                    } catch {
                        if result.firstError == nil { result.firstError = error }
                    }
                }
                for year in yearList {
                    do {
                        let record = try core.year(year: year, today: today)
                        result.years[year] = record
                        result.streak = record.streak
                    } catch {
                        if result.firstError == nil { result.firstError = error }
                    }
                }
                for date in reminderList {
                    do { result.reminders[date] = try core.reminders(date: date) } catch {
                        if result.firstError == nil { result.firstError = error }
                    }
                }
                if refreshSettings {
                    do { result.settings = try core.settings() } catch {
                        if result.firstError == nil { result.firstError = error }
                    }
                }
                return result
            }
        } catch {
            guard !Task.isCancelled else { return }
            report(error)
            return
        }

        // A `perform()` write landed while this refresh was in flight: do not
        // overwrite the newer local state with a pre-write snapshot.
        if writeSequence != startWriteSequence {
            if remainingRetries > 0, !Task.isCancelled {
                await refresh(remainingRetries: remainingRetries - 1)
            }
            return
        }

        let currentTargets = activeRefreshTargets()
        applyRefreshBatch(batch, keeping: currentTargets, today: today)
    }
}
