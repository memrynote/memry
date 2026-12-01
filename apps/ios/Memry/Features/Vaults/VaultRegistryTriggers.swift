import Foundation
import UIKit

// Split out of `VaultSelection.swift` at its ceiling by #4934.

extension Notification.Name {
    /// A vault's sync pass got through, so the server answered. The vault
    /// screen re-reads the registry when it is showing an offline notice.
    static let vaultSyncPassSucceeded = Notification.Name("memry.vaultSyncPassSucceeded")
}

extension VaultSelectionViewModel {
    /// Re-reads the registry while the notice is up, on the triggers that say
    /// the server may answer now: the foreground, a network path change, a
    /// sync pass that got through. Runs until its task is cancelled.
    func watchRegistryTriggers(_ center: NotificationCenter = .default) async {
        let triggers = [
            UIApplication.didBecomeActiveNotification,
            PathReachability.attachmentPathChanged,
            Notification.Name.vaultSyncPassSucceeded
        ]
        await withDiscardingTaskGroup { group in
            for name in triggers {
                group.addTask {
                    for await _ in center.notifications(named: name) { await self.registryReachable() }
                }
            }
        }
    }
}
