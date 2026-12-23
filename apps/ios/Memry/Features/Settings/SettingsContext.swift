import Foundation
import MemryCore
import Observation
import SwiftUI

// Spec 006. Everything a Settings screen reads, gathered once per opened vault
// and handed down the Settings stack through the environment.

@MainActor
@Observable
final class SettingsContext {
    let store: SettingsStore
    let local: LocalSettings
    let tasks: TasksStore
    /// Tags, properties and templates live on the vault's `Tasks` core object.
    let content: any TasksProtocol
    let notes: Notes
    let account: AccountModel
    let vaults: VaultSelectionViewModel
    let vaultId: String
    let vault: Vault
    let executor: CoreExecutor

    init(
        store: SettingsStore,
        local: LocalSettings = .shared,
        tasks: TasksStore,
        content: any TasksProtocol,
        notes: Notes,
        account: AccountModel,
        vaults: VaultSelectionViewModel,
        vaultId: String,
        vault: Vault,
        executor: CoreExecutor = .shared
    ) {
        self.store = store
        self.local = local
        self.tasks = tasks
        self.content = content
        self.notes = notes
        self.account = account
        self.vaults = vaults
        self.vaultId = vaultId
        self.vault = vault
        self.executor = executor
    }

    /// Runs one blocking call on the content core. Errors come back mapped.
    func run<T: Sendable>(_ work: @escaping @Sendable (any TasksProtocol) throws -> T) async -> Result<T, UserFacingError> {
        let content = content
        do {
            let value = try await executor.run { try work(content) }
            tasks.scheduleSync()
            return .success(value)
        } catch {
            let mapped = ErrorMapping.userFacing(error)
            Log.core.error("a settings content call failed", .code(mapped.code))
            return .failure(mapped)
        }
    }

    func read<T: Sendable>(_ work: @escaping @Sendable (any TasksProtocol) throws -> T) async -> Result<T, UserFacingError> {
        let content = content
        do {
            return .success(try await executor.run { try work(content) })
        } catch {
            return .failure(ErrorMapping.userFacing(error))
        }
    }
}

extension EnvironmentValues {
    /// The opened vault's Settings context, for screens outside Settings
    /// that run the same content calls (a tag's page renames and deletes the
    /// tag through it). `nil` until the vault's settings open.
    @Entry var settingsContext: SettingsContext?
}

/// So a Settings call can hand back `Result<T, UserFacingError>`: the error a
/// screen shows is already the mapped one.
extension UserFacingError: Error {}

/// The account half: plan, storage, devices and sync state.
@MainActor
@Observable
final class AccountModel {
    /// Read by the plans sheet, which buys for this account.
    let session: (any AuthSessionProtocol)?
    private let filler: (any VaultFilling)?
    private let local: LocalSettings

    private(set) var billing: BillingStatus?
    private(set) var storage: StorageUsage?
    private(set) var devices: [AccountDevice] = []
    private(set) var pending: UInt32 = 0
    private(set) var failure: UserFacingError?
    private(set) var isOffline = false
    /// Notified whenever `load()` or `refreshBilling()` reads a fresh status
    /// from the server so the root encryption gate stays in sync.
    var onBillingUpdated: (@MainActor (BillingStatus) async -> Void)?

    init(session: (any AuthSessionProtocol)?, filler: (any VaultFilling)?, local: LocalSettings = .shared) {
        self.session = session
        self.filler = filler
        self.local = local
    }

    var email: String? { billing?.email }
    var hasSession: Bool { session != nil }
    var thisDevice: AccountDevice? { devices.first { $0.isCurrent } }
    var otherDevices: [AccountDevice] {
        // Last seen first; a device that never synced ranks by when it was
        // added, so one linked a moment ago is at the top ("Linked just now").
        devices.filter { !$0.isCurrent }.sorted { Self.seconds($0) > Self.seconds($1) }
    }

    /// Epoch seconds of last activity; the server's timestamps may be s or ms.
    static func seconds(_ device: AccountDevice) -> Int64 {
        let value = device.lastSyncAt ?? device.createdAt ?? 0
        return value > 10_000_000_000 ? value / 1000 : value
    }

    /// The screen's first account call, so it starts the round: the notice
    /// shows what this round refused, never a refusal from an earlier one
    /// (#5373).
    func load() async {
        failure = nil
        await refreshPending()
        guard let session = signedIn else { return }
        do {
            let status = try await session.billing()
            billing = status
            isOffline = false
            await onBillingUpdated?(status)
        } catch {
            record(error)
        }
    }

    /// Desktop's "Refresh status": re-reads the entitlement from the store.
    func refreshBilling() async {
        guard let session else { return }
        do {
            let status = try await session.refreshBilling()
            billing = status
            await onBillingUpdated?(status)
        } catch {
            record(error)
        }
    }

    /// A status the server returned for a purchase made on this phone.
    func applied(_ status: BillingStatus) {
        billing = status
    }

    /// The web billing portal, for a subscription bought on memrynote.com.
    func billingPortal() async -> Result<URL, UserFacingError> {
        guard let session else { return .failure(BillingCopy.signInFirst) }
        do {
            let link = try await session.billingPortalUrl()
            guard let url = URL(string: link) else { return .failure(BillingCopy.manageFailed) }
            return .success(url)
        } catch {
            return .failure(mapped(error))
        }
    }

    /// A paid-sync read: the server refuses it with a 402 for an account known
    /// to be unpaid, so that account is not asked (desktop gates it the same
    /// way). An unknown plan still asks.
    func loadStorage() async {
        guard let session = signedIn else { return }
        if BillingFacts.isKnownUnpaid(billing) { return }
        do { storage = try await session.storage() } catch { record(error) }
    }

    func loadDevices() async {
        guard let session = signedIn else { return }
        do { devices = try await session.devices() } catch { record(error) }
    }

    func refreshPending() async {
        pending = (try? await filler?.pendingChanges()) ?? 0
    }

    /// A pass ended: `true` when it reached the server.
    func syncFinished(_ succeeded: Bool) {
        if succeeded {
            local.lastSyncedAt = .now
            isOffline = false
        } else {
            isOffline = true
        }
        Task { await refreshPending() }
    }

    /// - Returns: `nil` on success, otherwise the mapped refusal.
    func rename(_ device: AccountDevice, to name: String) async -> UserFacingError? {
        guard let session else { return nil }
        do {
            try await session.renameDevice(id: device.id, name: name)
            await loadDevices()
            return nil
        } catch {
            return mapped(error)
        }
    }

    func revoke(_ device: AccountDevice) async -> UserFacingError? {
        guard let session, !device.isCurrent else { return nil }
        do {
            try await session.revokeDevice(id: device.id)
            devices.removeAll { $0.id == device.id }
            return nil
        } catch {
            return mapped(error)
        }
    }

    func deleteVault(_ id: String) async -> UserFacingError? {
        guard let session else { return nil }
        do {
            try await session.deleteVault(vaultId: id)
            return nil
        } catch {
            return mapped(error)
        }
    }

    func approver() -> DeviceApprover? { session?.deviceApprover() }

    func clearFailure() { failure = nil }

    /// The session, while it is signed in. A sign-out tears the vault's pages
    /// down, and SwiftUI runs a pushed page's `.task` once more on the way out:
    /// its reads then went out with no session (401, `auth.invalidState`).
    private var signedIn: (any AuthSessionProtocol)? {
        guard let session, session.state() == .registered else { return nil }
        return session
    }

    private func record(_ error: any Error) {
        let mapped = mapped(error)
        if case .Api(.Transport) = error as? AuthError { isOffline = true }
        if case .Transport = error as? ApiError { isOffline = true }
        failure = mapped.isUserVisible ? mapped : nil
    }

    private func mapped(_ error: any Error) -> UserFacingError {
        let mapped = ErrorMapping.userFacing(error)
        Log.auth.error("an account settings call failed", .code(mapped.code))
        return mapped
    }
}
