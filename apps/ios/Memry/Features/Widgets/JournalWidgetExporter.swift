import Foundation
import MemryCore

// #4927. `journal.json`: three `month` reads (the month before the write day,
// its month and the month after) and seven `streak` reads (the write day and
// the six after it), inside the writer's one core job. Level, preview and
// streak are the core's, the same reads the Journal screens make; both are
// reads, so no day is created. Today is the device's local date where the
// writer runs, the day the widget cuts too; the app's debug pin
// (`MEMRY_JOURNAL_TODAY`) does not reach the extension and is not used. Only
// an entry's preview reaches the app group, never its text, tags,
// properties or attachments, and no preview with the content switch off.

struct JournalWidgetExporter: WidgetSnapshotExporter {
    let kinds = [WidgetKind.journal, WidgetKind.today]

    /// Previews, with the content switch on.
    let carriesContent = true

    func build(_ context: WidgetExportContext) throws -> JournalSnapshot {
        var file = JournalSnapshot(vaultId: context.vault.id(), writtenAt: context.now, days: [], entries: [:])
        // With Journal off the file holds no day: the widget draws module-off.
        guard context.device.features.journal else { return file }
        let journal = try context.vault.journal(store: context.secureStore)
        let today = CalendarDates.key(context.now)
        let month = String(today.prefix(7)) + "-01"
        for offset in -1 ... 1 {
            let (year, number) = JournalDates.yearMonth(CalendarDates.addMonths(month, offset))
            let record = try journal.month(year: Int64(year), month: UInt32(number), today: today)
            for day in record.days where day.hasEntry {
                file.entries[day.date] = JournalSnapshot.Entry(
                    level: Int(day.level),
                    preview: context.device.showContent ? day.preview : nil,
                    body: JournalSnapshot.Body(day.body)
                )
            }
        }
        for offset in 0 ..< JournalSnapshot.dayCount {
            let date = CalendarDates.addDays(today, offset)
            let streak = try journal.streak(today: date)
            file.days.append(JournalSnapshot.Day(
                date: date, startAt: CalendarDates.start(of: date), streak: Int(streak.current),
                longest: Int(streak.longest)
            ))
        }
        return file
    }
}

private extension JournalSnapshot.Body {
    /// A day with an entry always has a body state; none reads as empty.
    init(_ body: JournalBody?) {
        switch body {
        case .present: self = .present
        case .notPulled: self = .notPulled
        case .empty, nil: self = .empty
        }
    }
}
