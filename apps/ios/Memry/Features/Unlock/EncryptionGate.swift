import Foundation
import MemryCore
import Observation
import SwiftUI

/// Owns the signed-in account's encryption gate for the current app session:
/// resolves billing + key state, verifies local keys each session against
/// `/auth/key-verifier`, throttles foreground re-checks, tracks session-scoped
/// "Not now" dismissal, and handles StoreKit entitlement updates.
@MainActor
@Observable
final class EncryptionGateCoordinator {
    /// Minimum interval between automatic foreground billing refreshes.
    static let foregroundRefreshInterval: TimeInterval = 30

    enum Phase: Equatable {
        case checking
        case resolved(EncryptionGateState)
    }

    enum Presentation: Equatable {
        case checking
        case setup(planName: String?)
        case unlock
        case verificationRequired
        case vaults(allowsSync: Bool)
    }

    private(set) var phase: Phase = .checking
    /// Set when the user taps "Not now" on setup or unlock. Suppresses
    /// automatic re-presentation for this session; cleared on sign-out or relaunch.
    private(set) var setupDismissedForSession = false
    /// Set when the user explicitly opens setup or unlock from a banner or Settings.
    private(set) var userRequestedGate = false
    /// Most recent server billing snapshot read in this session.
    private(set) var lastBilling: BillingStatus?
    /// Incremented after each StoreKit entitlement update finishes applying so
    /// the active vault scope updates `AccountModel` without a second subscriber.
    private(set) var storeKitRevision = 0

    private let fetchBilling: @Sendable () async throws -> BillingStatus
    private let fetchKeyMaterial: @Sendable () async throws -> KeyMaterial?
    private let hasPendingRecovery: @MainActor () -> Bool
    private let retryRecovery: @MainActor () async throws -> Void
    private let readMasterKey: @MainActor () -> Data?
    private let deleteMasterKey: @MainActor () throws -> Void
    private let keyConfirmation: AccountKeyConfirmationStore
    private let now: () -> Date
    private var lastRefreshAt: Date?
    private var isRefreshing = false
    private var resolutionGeneration = 0
    private var verificationTask: Task<Void, Never>?

    init(
        fetchBilling: @escaping @Sendable () async throws -> BillingStatus,
        fetchKeyMaterial: @escaping @Sendable () async throws -> KeyMaterial?,
        readMasterKey: @escaping @MainActor () -> Data?,
        deleteMasterKey: @escaping @MainActor () throws -> Void,
        hasPendingRecovery: @escaping @MainActor () -> Bool = { false },
        retryRecovery: @escaping @MainActor () async throws -> Void = {},
        keyConfirmation: AccountKeyConfirmationStore = .shared,
        now: @escaping () -> Date = { .now }
    ) {
        self.fetchBilling = fetchBilling
        self.fetchKeyMaterial = fetchKeyMaterial
        self.hasPendingRecovery = hasPendingRecovery
        self.retryRecovery = retryRecovery
        self.readMasterKey = readMasterKey
        self.deleteMasterKey = deleteMasterKey
        self.keyConfirmation = keyConfirmation
        self.now = now
    }

    var state: EncryptionGateState? {
        guard case let .resolved(state) = phase else { return nil }
        return state
    }

    var allowsSync: Bool {
        state?.allowsSync ?? false
    }

    var presentation: Presentation {
        switch phase {
        case .checking:
            return .checking
        case let .resolved(gate):
            switch gate {
            case .verificationRequired, .recoveryRequired:
                return .verificationRequired
            case .notRequired, .offlineConfirmed:
                return .vaults(allowsSync: false)
            case .ready:
                return .vaults(allowsSync: true)
            case let .setupNeeded(planName):
                return (!setupDismissedForSession || userRequestedGate)
                    ? .setup(planName: planName)
                    : .vaults(allowsSync: false)
            case .unlockNeeded:
                return (!setupDismissedForSession || userRequestedGate)
                    ? .unlock
                    : .vaults(allowsSync: false)
            }
        }
    }

    func checkRecovery() {
        guard hasPendingRecovery() else { return }
        cancelVerification()
        phase = .resolved(.recoveryRequired)
    }

    func checkAndWatchConnectivity(_ center: NotificationCenter = .default) async {
        let changes = center.notifications(named: PathReachability.attachmentPathChanged)
        await checkInitial()
        for await _ in changes {
            guard !Task.isCancelled else { return }
            if state == .offlineConfirmed {
                await refreshIfNeeded(force: true)
            }
        }
    }

    /// Cold-launch / sign-in resolution. Runs once while in `.checking`.
    func checkInitial() async {
        guard phase == .checking, !isRefreshing else { return }
        checkRecovery()
        guard phase == .checking else { return }
        isRefreshing = true
        defer { isRefreshing = false }
        lastRefreshAt = now()
        do {
            let billing = try await fetchBilling()
            await applyBilling(billing)
        } catch {
            let mapped = ErrorMapping.userFacing(error)
            Log.auth.error("could not check billing for encryption gate", .code(mapped.code))
            checkRecovery()
            guard phase == .checking else { return }
            resolutionGeneration += 1
            let masterKey = readMasterKey()
            // Registration clears the previous session's confirmation. Older records may lack its owner.
            let incomplete = keyConfirmation.accountEmail?.isEmpty != false || keyConfirmation.confirmedVerifier == nil
            if keyConfirmation.awaitingVerification || (masterKey != nil && keyConfirmation.isConfirmed && incomplete) {
                commit(.verificationRequired, billing: nil)
                return
            }
            let confirmed = masterKey.map { keyConfirmation.isConfirmed(for: $0) } ?? false
            let resolved = EncryptionGateState.resolve(
                billing: nil,
                hasMasterKey: masterKey != nil,
                isMasterKeyConfirmed: confirmed,
                now: now()
            )
            commit(resolved, billing: nil)
        }
    }

    /// Foreground re-check (throttled to `foregroundRefreshInterval`) while
    /// signed in and not yet confirmed `.ready` against the server.
    func refreshIfNeeded(force: Bool = false) async {
        if phase == .checking {
            await checkInitial()
            return
        }
        if state == .ready, lastBilling != nil { return }
        if !force, let lastRefreshAt,
           now().timeIntervalSince(lastRefreshAt) < Self.foregroundRefreshInterval {
            return
        }
        guard !isRefreshing else { return }
        isRefreshing = true
        defer { isRefreshing = false }
        lastRefreshAt = now()
        do {
            if state == .recoveryRequired {
                guard force else { return }
                try await retryRecovery()
            }
            let billing = try await fetchBilling()
            await applyBilling(billing)
        } catch {
            let mapped = ErrorMapping.userFacing(error)
            Log.auth.info("foreground encryption gate refresh did not reach server", .code(mapped.code))
        }
    }

    /// Applies a fresh `BillingStatus` from initial check, foreground refresh,
    /// or Settings account refresh. Performs live server key verification when
    /// this session has not verified the local key or an older server omits `encryptionKeyState`.
    func applyBilling(_ billing: BillingStatus) async {
        verificationTask?.cancel()
        verificationTask = nil
        resolutionGeneration += 1
        let generation = resolutionGeneration
        if let immediate = resolveImmediate(billing) {
            commit(immediate, billing: billing)
            return
        }
        let resolved = await resolveWithServerCheck(billing)
        guard generation == resolutionGeneration else { return }
        commit(resolved, billing: billing)
    }

    /// Single entry point for `StoreKitBilling.entitlementChanged`.
    /// Commits immediate outcomes synchronously so `PlansView` can dismiss on
    /// purchase, and runs async server verification when required.
    func receiveStoreKitBilling(_ billing: BillingStatus) {
        verificationTask?.cancel()
        verificationTask = nil
        resolutionGeneration += 1
        let generation = resolutionGeneration
        if let immediate = resolveImmediate(billing) {
            commit(immediate, billing: billing)
            storeKitRevision += 1
            return
        }
        verificationTask = Task { [weak self] in
            guard let self else { return }
            let resolved = await self.resolveWithServerCheck(billing)
            guard generation == self.resolutionGeneration else { return }
            self.commit(resolved, billing: billing)
            self.storeKitRevision += 1
            self.verificationTask = nil
        }
    }

    /// Awaits any in-flight StoreKit verification before reacting to a purchase.
    func waitForVerification() async {
        await verificationTask?.value
    }

    /// User tapped "Not now": stay in local-only mode for the rest of this session.
    func dismissSetupForSession() {
        setupDismissedForSession = true
        userRequestedGate = false
    }

    /// User tapped a persistent reminder banner or Settings action.
    func requestGate() {
        guard state?.isPending == true else { return }
        userRequestedGate = true
    }

    /// User is leaving for web checkout: clear the foreground throttle so
    /// returning from Safari checks billing immediately.
    func prepareForWebCheckout() {
        lastRefreshAt = nil
    }

    /// Recovery key setup succeeded and the new `.masterKey` is in keychain.
    func markSetupCompleted() {
        keyConfirmation.accountEmail = lastBilling?.email
        cancelVerification()
        if var billing = lastBilling {
            billing.encryptionKeyState = .configured
            lastBilling = billing
        }
        setupDismissedForSession = false
        userRequestedGate = false
        phase = .resolved(.ready)
    }

    /// Unlock by recovery phrase or device linking succeeded.
    func markUnlocked() {
        keyConfirmation.accountEmail = lastBilling?.email
        cancelVerification()
        setupDismissedForSession = false
        userRequestedGate = false
        phase = .resolved(.ready)
    }

    /// Setup discovered that the account already has a confirmed key (via
    /// `GET /auth/key-verifier` or `409` on `POST /auth/setup`): route to unlock.
    func markAlreadyConfigured() {
        cancelVerification()
        if var billing = lastBilling {
            billing.encryptionKeyState = .configured
            lastBilling = billing
        }
        setupDismissedForSession = false
        userRequestedGate = true
        phase = .resolved(.unlockNeeded)
    }

    private func cancelVerification() {
        verificationTask?.cancel()
        verificationTask = nil
        resolutionGeneration += 1
    }

    /// Resolves cases that require no `/auth/key-verifier` round trip; returns
    /// `nil` when the session needs live verification.
    private func resolveImmediate(_ billing: BillingStatus) -> EncryptionGateState? {
        if hasPendingRecovery() { return .recoveryRequired }
        if billing.encryptionKeyState == .unconfigured {
            keyConfirmation.clear()
        }
        guard EncryptionGateState.isPaidActive(billing, now: now()) else {
            return .notRequired
        }
        if billing.encryptionKeyState == .unconfigured {
            return .setupNeeded(planName: EncryptionGateState.displayPlanName(billing.plan))
        }
        if let masterKey = readMasterKey() {
            // Another device may have reset the account since the last session.
            guard state == .ready, let lastBilling, lastBilling.email == billing.email else { return nil }
            return keyConfirmation.isConfirmed(for: masterKey) ? .ready : nil
        }
        return billing.encryptionKeyState == .configured ? .unlockNeeded : nil
    }

    private func resolveWithServerCheck(_ billing: BillingStatus) async -> EncryptionGateState {
        if let masterKey = readMasterKey() {
            do {
                guard let material = try await fetchKeyMaterial(),
                      material.encryptionKeyState != .unconfigured
                else {
                    keyConfirmation.clear()
                    return .setupNeeded(planName: EncryptionGateState.displayPlanName(billing.plan))
                }
                let localVerifier = try? accountKeyVerifier(masterKey: masterKey)
                if let localVerifier, accountKeyVerifierMatches(local: localVerifier, server: material.keyVerifier) {
                    keyConfirmation.markConfirmed(keyVerifier: material.keyVerifier, accountEmail: billing.email)
                    return .ready
                }
                Log.auth.notice("local master key did not match server verifier; removing stale key")
                do {
                    try deleteMasterKey()
                } catch {
                    let mapped = ErrorMapping.userFacing(error)
                    Log.secureStore.error("could not delete mismatched master key", .code(mapped.code))
                }
                keyConfirmation.clear()
                return .unlockNeeded
            } catch {
                let mapped = ErrorMapping.userFacing(error)
                Log.auth.error("could not verify local master key against server", .code(mapped.code))
                guard VaultSelectionViewModel.localFirstCodes.contains(mapped.code) else { return .notRequired }
                return keyConfirmation.verificationFallback(for: masterKey, email: billing.email)
            }
        }
        // Older sync-server (`billing.encryptionKeyState == nil`) with no local key:
        // ask `/auth/key-verifier` to distinguish unconfigured setup from unlock.
        do {
            guard let material = try await fetchKeyMaterial(),
                  material.encryptionKeyState != .unconfigured
            else {
                keyConfirmation.clear()
                return .setupNeeded(planName: EncryptionGateState.displayPlanName(billing.plan))
            }
            return .unlockNeeded
        } catch {
            let mapped = ErrorMapping.userFacing(error)
            Log.auth.error("could not check key material for legacy billing response", .code(mapped.code))
            return .notRequired
        }
    }

    private func commit(_ resolved: EncryptionGateState, billing: BillingStatus?) {
        let previous = state
        lastBilling = billing
        lastRefreshAt = now()
        if previous == .notRequired, resolved.isPending {
            setupDismissedForSession = false
        }
        if resolved == .offlineConfirmed { keyConfirmation.requiresLiveCheck = true }
        if resolved == .verificationRequired { keyConfirmation.requireVerification() }
        if !resolved.isPending {
            setupDismissedForSession = false
            userRequestedGate = false
        }
        phase = .resolved(resolved)
    }
}

extension EnvironmentValues {
    /// The signed-in session's encryption gate coordinator. `nil` when signed out.
    @Entry var encryptionGate: EncryptionGateCoordinator?
}
