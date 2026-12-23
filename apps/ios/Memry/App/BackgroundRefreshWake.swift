import Foundation
import MemryCore

// #4936. One background refresh wake, the same in a warm and a cold launch:
// the vault's sync pass, then the widget outbox's replay, a second pass that
// sends what the replay wrote, the snapshot write for every exporter, then the
// Live Activity. Warm, the shell's writer and action host run it; cold, both
// are built over the headless session (#4934, #4935). An expiry stops it
// between two steps. Each snapshot file is written atomically, so a wake cut
// short leaves every file either old or new, and only a file that changed
// reloads its widgets.

/// The open vault's half of a wake, registered by its scope while it lives.
@MainActor
final class RefreshShell {
    let filler: (any VaultFilling)?
    let writer: WidgetSnapshotWriter
    let host: WidgetActionHost?

    init(filler: (any VaultFilling)?, writer: WidgetSnapshotWriter, host: WidgetActionHost?) {
        self.filler = filler
        self.writer = writer
        self.host = host
    }
}

@MainActor
struct RefreshWake {
    let sync: @MainActor () async -> Void
    /// Applies the pending widget actions; returns the pass sending what
    /// they wrote, nil when they wrote nothing.
    let replay: @MainActor () async -> Task<Void, Never>?
    let export: @MainActor () async -> Void
    let activities: @MainActor () async -> Void

    func run() async {
        // An expiry before the wake starts (during the cold open's first-sync
        // check) already completed the task.
        guard !Task.isCancelled else { return }
        Log.sync.info("a background refresh started")
        await sync()
        guard !Task.isCancelled else { return }
        if let push = await replay() {
            Log.sync.info("a background refresh sends the widget actions it applied")
            await push.value
        }
        guard !Task.isCancelled else { return }
        await export()
        guard !Task.isCancelled else { return }
        await activities()
        Log.sync.info("a background refresh finished")
    }

    /// The record sync. With a calendar (the Calendar module on) it is the
    /// calendar's pass instead: records, this device's provider pushes and
    /// due pulls, then due subscribed feeds.
    static func pass(filler: (any VaultFilling)?, calendar: CalendarStore?) -> @MainActor () async -> Void {
        {
            if let calendar {
                await calendar.sync(forceProviders: false)
                _ = await calendar.refreshFeeds()
            } else if let filler {
                do {
                    _ = try await filler.syncNow()
                } catch {
                    Log.sync.error("a background sync pass failed", .code(ErrorMapping.userFacing(error).code))
                }
            }
        }
    }

    /// Replays through `host`.
    ///
    /// - Parameter opening: the host was made for this wake and has not
    ///   opened; the wake's pass stands for its pull. The shell's host has
    ///   opened, or opens once the vault's first sync ends.
    static func replay(_ host: WidgetActionHost?, opening: Bool) -> @MainActor () async -> Task<Void, Never>? {
        {
            guard let host else { return nil }
            let drained = opening ? await host.open(passed: true) : await host.applyWhenOpen()
            // A drain that joined a run another host of the vault started
            // (they share one queue) counts that run's actions, but the push
            // is the starting host's, so `pushing` may not be it. That host
            // sends it under its own hold; the wake may complete first.
            return drained.applied > 0 ? host.pushing : nil
        }
    }
}
