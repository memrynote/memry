import Foundation
import MemryCore

// The vault half of the composition root, split out of `AuthStartup.swift` at
// its ceiling by #4934. Every vault model and the background open share the
// one `SharedVaultOpener` the startup holds, so one vault never gets two
// handles or two fillers in this process.

extension AuthStartup {
    /// T155. The vault picker for an account that is unlocked.
    ///
    /// `nil` before the session exists, which is the same rule
    /// ``unlockModel(for:)`` follows: no session, no account, nothing to list.
    /// The opener is built here rather than inside the view model so that the
    /// production graph — the real `VaultFiles`, the process's one executor,
    /// the core's own registry read — is what the screen runs on.
    ///
    /// **T237.** The mint is what closes spec-defect 136. Without it the
    /// screen opens a local database that nothing has ever filled and reports
    /// "no notes" against an account holding ninety-four; with it, the browse
    /// surface sits on the far side of `VaultSync.firstSync`.
    func vaultModel(
        for state: AuthState, snapshot: LaunchSnapshot = .shared, local: LocalVaultStore = LocalVaultStore()
    ) -> VaultSelectionViewModel? {
        guard let session else { return nil }
        switch state {
        case .registered: break
        case .sessionExpired:
            guard session.state() == .sessionExpired, !hasPendingRecovery, !keyConfirmation.awaitingVerification,
                  let key = readMasterKey(), keyConfirmation.isConfirmed(for: key) else { return nil }
        default: return nil
        }
        let secureStore = Keychain(emitter: emitter, items: keychainItems)
        let copies = ResetVaultCopies(local: local) { [vaultHandles] in vaultHandles.hasLocalData($0) }
        let content = coreSession.map { LocalVaultContent(files: vaultFiles, session: $0, executor: executor) }
        return VaultSelectionViewModel(
            // The free path's vault joins the account here, as a vault of its
            // own, and stays listed and local while the account cannot take it.
            registry: AttachingVaultRegistry(
                inner: CoreVaultRegistry(session: session, copies: copies) { [emitter, keychainItems] in
                    // A read that throws is a locked phone, and the list then
                    // shows placeholders rather than failing.
                    try? Keychain(emitter: emitter, items: keychainItems).get(key: .masterKey)
                },
                attach: LocalVaultAttach(
                    session: session, store: local, snapshot: snapshot, secureStore: secureStore
                ) { try await content?.isEmpty($0) ?? false },
                copies: copies
            ),
            opener: vaultHandles,
            mint: accountMint,
            // Phase 3's writes: the core derives this device's identity from
            // the signing key here, so a browse screen built without it can
            // read the vault but never write to it.
            secureStore: secureStore,
            session: session,
            snapshot: snapshot,
            syncable: { !local.isUnattached($0) && !local.isOfflineCopy($0) },
            local: local,
            localMerge: content.map { content in
                LocalVaultMerge(files: vaultFiles, store: local) { try await !content.isEmpty($0) }
            }
        )
    }

    /// The local vault for a signed-in account whose encryption gate does not
    /// allow cloud sync yet: a free account, or a paid account whose recovery
    /// key setup or unlock is still pending.
    ///
    /// Keeps `session` attached so Settings and Plans stay signed in, while
    /// avoiding `/sync/vaults`, vault attachment, and sync fillers.
    func signedInLocalVaultModel(for state: AuthState) -> VaultSelectionViewModel? {
        guard state == .registered, let session else { return nil }
        return VaultSelectionViewModel(
            registry: EnsuringLocalVaultRegistry(store: LocalVaultStore()),
            opener: vaultHandles,
            mint: nil,
            secureStore: Keychain(emitter: emitter, items: keychainItems),
            session: session,
            syncable: { _ in false }
        )
    }

    /// Coordinator that decides whether a registered account needs recovery key
    /// setup, unlock, local-only mode, or synced vaults.
    func encryptionGate(for state: AuthState) -> EncryptionGateCoordinator? {
        guard state == .registered, let session else { return nil }
        let store = Keychain(emitter: emitter, items: keychainItems)
        return EncryptionGateCoordinator(
            fetchBilling: { try await session.billing() },
            fetchKeyMaterial: { try await session.keyMaterialIfConfigured() },
            readMasterKey: readMasterKey,
            deleteMasterKey: { [emitter, keychainItems] in
                try Keychain(emitter: emitter, items: keychainItems).delete(key: .masterKey)
            },
            hasPendingRecovery: { store.hasPendingRecovery },
            retryRecovery: { try await session.retryPendingRecovery() },
            keyConfirmation: keyConfirmation
        )
    }

    var hasPendingRecovery: Bool {
        Keychain(emitter: emitter, items: keychainItems).hasPendingRecovery
    }

    func readMasterKey() -> Data? {
        do {
            return try Keychain(emitter: emitter, items: keychainItems).get(key: .masterKey)
        } catch {
            let mapped = ErrorMapping.userFacing(error)
            Log.secureStore.error("could not read the master key for encryption gate", .code(mapped.code))
            return nil
        }
    }

    /// The free path: the local vault, with no session, no filler and so no
    /// sync pass or socket. Writes still need a device identity, which the
    /// opener mints before the vault opens.
    func localVaultModel() -> VaultSelectionViewModel {
        VaultSelectionViewModel(
            registry: LocalVaultRegistry(store: LocalVaultStore()),
            opener: vaultHandles,
            secureStore: Keychain(emitter: emitter, items: keychainItems)
        )
    }

    /// The last vault, opened with no screen for a process the system launched
    /// in the background. `nil` when there is none, the phone is locked, or
    /// the account is signed out. Restores the session first when the shell
    /// has not, through the same ``begin()``. The caller ends the vault's
    /// lease when its work is over.
    func backgroundVault() async -> BackgroundVault? {
        if case .starting = phase {
            // A restore on a phone not unlocked since boot fails on the
            // keychain, and its `.unavailable` is final for the process: the
            // shell, which starts once the user unlocks, would show it. A read
            // that throws is that locked phone; an absent key is not.
            do {
                _ = try Keychain(emitter: emitter, items: keychainItems).get(key: .masterKey)
            } catch {
                Log.secureStore.notice(
                    "the key store is locked, no session restored in the background",
                    .code(ErrorMapping.userFacing(error).code)
                )
                return nil
            }
        }
        await begin()
        let state: AuthState? = if case let .ready(model) = phase { model.state } else { nil }
        return await BackgroundVaultOpen(
            opener: vaultHandles,
            mint: accountMint,
            secureStore: Keychain(emitter: emitter, items: keychainItems),
            local: LocalVaultStore(),
            snapshot: .shared,
            keyConfirmation: keyConfirmation
        ).open(state: state)
    }

    /// Wrapped so the free path's vault is queued once it joins the account.
    private var accountMint: (any VaultFillerMinting)? {
        coreSession.map {
            LocalSeedingMint(
                inner: CoreVaultFillerMint(session: $0, executor: executor),
                store: LocalVaultStore(),
                executor: executor
            )
        }
    }
}
