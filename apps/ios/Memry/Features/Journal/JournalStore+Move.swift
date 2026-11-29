import Foundation
import MemryCore

extension JournalStore {
    /// Appends a block snapshot (from a note or another journal day) to
    /// `targetDate`'s journal entry. Seeds an empty target day from its
    /// template first so the moved item lands below any template content.
    ///
    /// Returns the target day's record id once durable.
    func appendBlockSnapshot(_ snapshot: String, toDate targetDate: String) async throws -> String {
        _ = await seedIfNeeded(targetDate)
        let outcome = await perform(date: targetDate) { core in
            Result { try core.appendBlockSnapshot(date: targetDate, snapshot: snapshot) }
        }
        guard let outcome else { throw CancellationError() }
        switch outcome {
        case let .success(result):
            NotesTelemetry.journalUpdated(targetDate)
            return result.id
        case let .failure(error):
            report(error)
            throw error
        }
    }
}
