import Foundation
import Testing

@testable import Memry

// #6189: the Today tab's Done section is the local day, read through the store
// and the real core. The core stamps `completedAt` in UTC, and a day with a
// clock change is 23 or 25 hours long, so these days sit on the change.

@MainActor
@Suite("Tasks done today")
struct TasksDoneTodayTests {
    /// Berlin falls back on 2026-10-25: 00:30 CEST is 22:30 UTC the day before.
    @Test func berlin_fall_back_0030_counts() async throws {
        let progress = try await progress(
            zone: "Europe/Berlin", now: "2026-10-25T11:00:00Z",
            today: "2026-10-24T22:30:00Z", yesterday: "2026-10-24T21:30:00Z"
        )
        #expect(progress?.done == 1)
        #expect(progress?.total == 2)
    }

    /// Berlin springs forward on 2026-03-29: 23:30 CET the evening before is
    /// 22:30 UTC, yesterday at noon CEST.
    @Test func berlin_spring_eve_2330_is_yesterday() async throws {
        let progress = try await progress(
            zone: "Europe/Berlin", now: "2026-03-29T10:00:00Z",
            today: "2026-03-28T23:30:00Z", yesterday: "2026-03-28T22:30:00Z"
        )
        #expect(progress?.done == 1)
        #expect(progress?.total == 2)
    }

    /// New York falls back on 2026-11-01: 00:30 EDT is 04:30 UTC.
    @Test func new_york_fall_back_0030_counts() async throws {
        let progress = try await progress(
            zone: "America/New_York", now: "2026-11-01T17:00:00Z",
            today: "2026-11-01T04:30:00Z", yesterday: "2026-11-01T03:30:00Z"
        )
        #expect(progress?.done == 1)
        #expect(progress?.total == 2)
    }

    /// At 00:45 in Istanbul (UTC+3), 00:30 local is 21:30 UTC the day before.
    @Test func istanbul_0030_counts() async throws {
        let progress = try await progress(
            zone: "Europe/Istanbul", now: "2026-01-14T21:45:00Z",
            today: "2026-01-14T21:30:00Z", yesterday: "2026-01-14T20:00:00Z"
        )
        #expect(progress?.done == 1)
        #expect(progress?.total == 2)
    }

    /// Today's progress at `now` in `zone`, over one open task and one task
    /// done at each of `today` and `yesterday`, all due on the local day.
    private func progress(
        zone: String, now: String, today: String, yesterday: String
    ) async throws -> (done: Int, total: Int)? {
        let zone = try #require(TimeZone(identifier: zone))
        let now = try Date(now, strategy: .iso8601)
        let vault = try TasksTestVault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let project = try vault.project()
        let due = TaskDates.key(now, zone: zone)
        _ = try vault.task("[agent] still open", project: project, due: due)
        for instant in [today, yesterday] {
            let done = try vault.task("[agent] done \(instant)", project: project, due: due)
            try vault.complete(done, at: Date(instant, strategy: .iso8601), zone: zone)
        }
        vault.store.clock = { now }
        vault.store.timeZone = { zone }
        await vault.store.load()
        await vault.store.selectTab(.today)
        return vault.store.todayProgress
    }
}
