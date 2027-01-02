import Foundation
import MemryCore

// #4934. The last vault, opened with no screen for work the system started in
// the background: a refresh, later a widget's intent (#4935) and the semantic
// embedding task (#4624). It opens through the shell's `SharedVaultOpener`,
// so when the shell starts in the same process its own open gets this handle
// and this filler.

/// A vault open for a background entry, held until the entry calls ``end()``.
struct BackgroundVault: Sendable {
    let vault: Vault
    /// `nil` for the local vault while no account holds it.
    let filler: (any VaultFilling)?
    let secureStore: any SecureStore
    let opener: SharedVaultOpener
    let lease: VaultLease

    /// The work is over, finished or not. The vault stays open while the shell
    /// still holds it.
    @MainActor
    func end() { opener.release(lease) }
}

/// Decides whether a background entry may open the last vault, and opens it.
///
/// Shows nothing, reads no vault list from the network and leaves
/// `LaunchSnapshot` as it was. Every "no" is `nil` and a log line, never a
/// throw: a background entry has nobody to show an error to.
@MainActor
struct BackgroundVaultOpen {
    let opener: SharedVaultOpener
    /// The account's mint, `nil` when no session was built.
    let mint: (any VaultFillerMinting)?
    let secureStore: any SecureStore
    let local: LocalVaultStore
    let snapshot: LaunchSnapshot
    var keyConfirmation: AccountKeyConfirmationStore = .shared

    /// - Parameter state: the restored session's state, `nil` when the core
    ///   could not be reached.
    func open(state: AuthState?) async -> BackgroundVault? {
        guard let last = snapshot.lastVaultSummary else {
            Log.storage.info("no vault to open in the background")
            return nil
        }
        // Read before anything opens. A read that throws is a locked phone
        // (`errSecInteractionNotAllowed`), not an absent key, and the open's
        // device identity needs the same keychain.
        let masterKey: Data?
        do {
            guard try secureStore.get(key: .pendingRecovery) == nil else { return nil }
            masterKey = try secureStore.get(key: .masterKey)
        } catch {
            Log.secureStore.notice(
                "the key store is locked, no vault opened in the background",
                .code(ErrorMapping.userFacing(error).code)
            )
            return nil
        }
        let unattached = local.isUnattached(last.id)
        let target: VaultSummary
        if unattached {
            target = last
        } else {
            guard state == .registered else {
                Log.auth.notice("signed out, no vault opened in the background")
                return nil
            }
            guard masterKey != nil else {
                Log.secureStore.notice("this device is not unlocked, no vault opened in the background")
                return nil
            }
            // #8054: require verified ownership of the cached account vault
            // before opening or syncing in the background (matching
            // `VaultSelectionViewModel.cachedVault`). Never mutate unverified
            // cache state here.
            guard !keyConfirmation.awaitingVerification,
                  let verified = snapshot.accountVault(store: secureStore) else {
                Log.auth.notice("cached vault ownership is unverified, no vault opened in the background")
                return nil
            }
            target = verified
        }
        let eligible = !unattached && !local.isOfflineCopy(target.id)
        let allowsSync = eligible && !keyConfirmation.requiresLiveCheck
            && masterKey.map { keyConfirmation.isConfirmed(for: $0) } == true
        if eligible, !allowsSync {
            Log.auth.notice("local master key is unconfirmed; background vault opened without sync")
        }
        let named = unattached
            ? local.summary ?? target
            : CoreVaultRegistry.opened([target], masterKey: masterKey).first ?? target
        do {
            let opened = try await opener.open(target.id, named: VaultLabel(named).text, mint: allowsSync ? mint : nil)
            Log.storage.notice("a vault was opened in the background")
            return BackgroundVault(
                vault: opened.vault,
                filler: opened.filler,
                secureStore: secureStore,
                opener: opener,
                lease: opened.lease
            )
        } catch {
            let code = ErrorMapping.userFacing(error).code
            Log.storage.error("a vault could not be opened in the background", .code(code))
            return nil
        }
    }
}
