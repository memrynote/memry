import Foundation
import MemryCore

// A paid account whose vault slots are all used, signed in on a device that
// holds a local vault with content (desktop's `needs-decision`,
// `apps/desktop/src/main/sync/vault-account-binding.ts`).
//
// Before this, the device reopened the local vault it was last on. That vault
// cannot sync, so a paying user saw "Sync needs a plan" with an empty Sync now
// and no way to tell that the account's own vault sat one switch away. Now the
// account's vault opens and syncs, and the user is asked once what happens to
// the local one: merge it into the account's vault, keep it on this device, or
// choose a plan with room for both.

/// Which vault `VaultSelectionViewModel.load()` opens without asking.
enum VaultAutoOpen {
    /// `nil` when the user has to choose.
    ///
    /// The last open vault reopens, unless it is the local vault the plan had
    /// no room for and the user never chose to keep it: then the account's
    /// vault opens instead, when there is exactly one.
    static func pick(_ rows: [VaultSummary], last: String?, local: LocalVaultStore) -> VaultSummary? {
        guard rows.count > 1 else { return rows.first }
        let waiting = LocalVaultPrompt.waitingId(local)
        if let last, last != waiting, let row = rows.first(where: { $0.id == last }) { return row }
        let account = rows.filter { $0.id != waiting }
        if waiting != nil, account.count == 1 { return account[0] }
        return nil
    }
}

/// The question about the local vault, asked over the account vault `target`.
struct LocalVaultPrompt: Identifiable, Equatable {
    let local: VaultSummary
    let target: VaultSummary
    /// Why the last merge did not happen, shown in the prompt it reopened.
    var failure: UserFacingError?
    var id: String { local.id }

    /// The prompt for a just-opened vault, or `nil` when there is nothing to ask.
    static func of(opened: VaultSummary, local: LocalVaultStore) -> LocalVaultPrompt? {
        guard !local.isOfflineCopy(opened.id), let summary = local.summary,
              summary.id == waitingId(local), opened.id != summary.id else { return nil }
        return LocalVaultPrompt(local: summary, target: opened, failure: nil)
    }

    /// The local vault's id while it waits for the user's decision.
    static func waitingId(_ local: LocalVaultStore) -> String? {
        guard let id = local.id, local.isUnattached(id), local.isRefusedByLimit, !local.isKeptLocal else { return nil }
        return id
    }
}

extension VaultSelectionViewModel {
    /// The local vault stays on this device, and opens like any other vault.
    func keepLocalVault() {
        local.setKeptLocal(true)
        localPrompt = nil
    }

    /// Settings asks again: the account's vault opens, and the prompt with it.
    func askAboutLocalVault() async {
        local.setKeptLocal(false)
        await chooseAgain()
    }

    /// Closes every vault, merges, and opens the account's vault. A merge that
    /// did not happen reopens the prompt with the reason.
    func mergeLocalVault(_ prompt: LocalVaultPrompt) async {
        guard let localMerge else { return }
        dropVault()
        opener.releaseAll()
        do {
            // The picker includes local copies and can predate a reset on another device.
            guard let session, try await session.vaults().contains(where: { $0.id == prompt.target.id }),
                  try await session.cloudResetStatus() == .none else {
                throw LocalVaultMergeBlocked(targetName: VaultLabel(prompt.target).text)
            }
            try await localMerge.run(local: prompt.local.id, into: prompt.target)
            local.forget()
            await load()
        } catch {
            let mapped = ErrorMapping.userFacing(error)
            Log.storage.error("the local vault could not be merged", .code(mapped.code))
            await load()
            localPrompt?.failure = mapped
        }
    }
}

/// Replacing the destination would lose offline or unpushed data.
struct LocalVaultMergeBlocked: Error, Equatable {
    let targetName: String
}

extension ErrorMapping {
    static func userFacing(_ error: LocalVaultMergeBlocked) -> UserFacingError {
        UserFacingError(
            code: "vault.mergeBlocked",
            title: String(localized: "\u{201C}\(error.targetName)\u{201D} has changes that have not synced yet."),
            guidance: String(localized: "Try again once it has finished syncing. Nothing was moved."),
            recourse: .retry,
            isUserVisible: true
        )
    }
}

/// Merges the local vault into the account's vault: desktop's `merge`, which
/// adopts the account vault's id for the local database
/// (`vault-binding-resolve.ts`, `adoptVaultLocally`).
///
/// A core vault records its id rather than deriving it from the directory
/// (`Vault.open`), and the vault key is the account's, not the vault's
/// (chapter 01 §1.7). So the local folder moves to the account vault's id, and
/// the next open syncs it: the first sync pulls the account's vault into it,
/// then the outbox, which holds every local write, pushes the local notes.
///
/// The account vault's folder on this device is a copy the server can rebuild,
/// so it is replaced, but only when it has nothing left to push.
struct LocalVaultMerge: Sendable {
    let files: VaultFiles
    let store: LocalVaultStore
    /// Whether the vault's database holds outbox rows. Production passes
    /// `LocalVaultContent.isEmpty`, negated.
    let hasPending: @Sendable (String) async throws -> Bool

    /// Every handle to both vaults must be released first.
    func run(local: String, into target: VaultSummary) async throws {
        let source = try files.vaultDirectory(local)
        let destination = try files.vaultDirectory(target.id)
        let manager = FileManager.default
        let exists = manager.fileExists(atPath: destination.path)
        if exists, try await hasPending(target.id) {
            throw LocalVaultMergeBlocked(targetName: VaultLabel(target).text)
        }
        guard !store.isOfflineCopy(target.id) else {
            throw LocalVaultMergeBlocked(targetName: VaultLabel(target).text)
        }
        if exists {
            // Moved aside before it goes: a sync still running over the old
            // copy keeps writing to the moved files, never to the merged ones.
            let aside = try files.vaultsDirectory()
                .appendingPathComponent(".replaced-\(UUID().uuidString)", isDirectory: true)
            try manager.moveItem(at: destination, to: aside)
            do {
                try manager.removeItem(at: aside)
            } catch {
                Log.storage.error("the replaced vault copy could not be removed", .code(ErrorMapping.userFacing(error).code))
            }
        }
        try manager.moveItem(at: source, to: destination)
        Log.storage.notice("the local vault was merged into the account's vault")
    }
}
