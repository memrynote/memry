import MemryCore
import Observation
import SwiftUI

// T147. What the app shows before anything is signed in. The runtime half of
// the composition root is `AuthStartup.swift`, split out by T237 when this
// file reached its 400-line ceiling.

struct AuthRootView: View {
    /// The process's one root (`AppComposition`), which a background entry
    /// may have started before this view existed.
    let startup: AuthStartup
    @Environment(\.scenePhase) private var scenePhase
    @State private var gate: EncryptionGateCoordinator?
    @State private var unlock: RecoveryPhraseViewModel?
    @State private var link: DeviceLinkingViewModel?
    @State private var vaults: VaultSelectionViewModel?
    /// Whether the held `vaults` model was built for synced (`true`) or
    /// local-only (`false`) mode, so completing setup/unlock swaps to synced.
    @State private var vaultsAllowSync: Bool?
    /// First-device or paid-activation setup for an account whose recovery key
    /// is unconfigured.
    @State private var setup: AccountSetupViewModel?
    /// Whether the two welcome screens have been through once on this install.
    ///
    /// A presentation preference, so `@AppStorage` and not the keychain: it
    /// carries no key material, and a user who reinstalls for a clean app is
    /// entitled to see the pitch again.
    @AppStorage("onboarding.welcomeSeen") private var welcomeSeen = false
    /// The free path's vault id, observed so choosing it re-renders. Owned by
    /// `LocalVaultStore`; the key is the same.
    @AppStorage("localVault.id") private var storedVaultId: String?
    @AppStorage("localVault.attached") private var attached = false
    private var localVaultId: String? { attached ? nil : storedVaultId }
    /// The user asked to sign in from a screen that has something behind it.
    @State private var wantsSignIn = false
    @State private var reconnecting = false
    /// This install has been signed in. Signed out again with no local vault,
    /// it opens on sign-in, not on the choice that starts a local vault: a
    /// returning user who took that choice ended up with a vault their plan
    /// could not sync beside the account's own.
    @AppStorage("account.everSignedIn") private var everSignedIn = false
    /// The local vault's browse model, held so a re-render does not reopen it.
    @State private var localVaults: VaultSelectionViewModel?

    var body: some View {
        Group {
            switch startup.phase {
            case .starting:
                LaunchView()
            case let .ready(model):
                accountShell(for: model, vaults: vaults)
                .sheet(isPresented: $reconnecting, onDismiss: {
                    if model.isReconnecting { Task { await model.run(.cancelReconnect) } }
                }) {
                    SignInView(model: model, onBack: { reconnecting = false })
                        .interactiveDismissDisabled(model.isWorking)
                }
                .environment(\.encryptionGate, gate)
                .modifier(AccountResetNotice(
                    session: startup.session,
                    vaultsAllowSync: model.state == .registered ? vaultsAllowSync : nil
                ) { id in
                    vaults = startup.vaultModel(for: model.state)
                    vaults?.preferredVaultID = id
                })
                .onChange(of: model.rootState, initial: true) { _, state in
                    route(for: state)
                }
                .onChange(of: gate?.presentation) { _, _ in
                    syncPresentation(for: model.state)
                }
                .onChange(of: gate?.state == .offlineConfirmed) { _, _ in
                    syncPresentation(for: model.state)
                }
                .task(id: model.state == .registered) {
                    guard model.state == .registered else { return }
                    ensureGate(for: model.state)
                    await gate?.checkAndWatchConnectivity()
                }
                .onChange(of: scenePhase) { _, phase in
                    guard phase == .active, model.state == .registered else { return }
                    guard unlock?.isWorking != true, link?.phase != .finalizing else { return }
                    Task { await gate?.refreshIfNeeded() }
                }
                // T155. The phrase screen's success is what ends it: the master
                // key is in the store, so §C.2's `Unlocking -> Unlocked` has
                // happened and the next question is which vault.
                .onChange(of: unlock?.isUnlocked ?? false) { _, unlocked in
                    guard unlocked else { return }
                    gate?.markUnlocked()
                }
                // T153/T154. A completed link ends the unlock step exactly as
                // a correct phrase does: the master key is in the store.
                .onChange(of: link?.isLinked ?? false) { _, linked in
                    guard linked else { return }
                    gate?.markUnlocked()
                }
            case let .unavailable(error):
                AuthUnavailableView(error: error)
            }
        }
        // In-app feedback sends through the session, signed in or not.
        .environment(\.feedbackSession, startup.session)
        .task { await startup.begin() }
    }

    func accountShell(for model: SignInViewModel, vaults: VaultSelectionViewModel?) -> AccountShell<some View> {
        let visibleVaults = Self.shownVaults(vaults, in: model.rootState)
        // Keep the vault in the same shell branch behind the sheet. Standalone actions follow the core.
        let shellState = visibleVaults == nil ? model.state : model.rootState
        return AccountShell(state: shellState, account: startup.account) {
            if model.state == .registered {
                registeredContent(for: model)
            } else if let visibleVaults {
                VaultListView(model: visibleVaults, reconnect: { reconnecting = true })
            } else {
                entry(model)
            }
        }
    }

    @ViewBuilder
    private func registeredContent(for model: SignInViewModel) -> some View {
        if let gate, gate.presentation == .verificationRequired {
            VerificationRetryView(gate: gate)
        } else if let setup {
            AccountSetupView(
                model: setup,
                onEstablished: { gate?.markSetupCompleted() },
                onAlreadyConfigured: { gate?.markAlreadyConfigured() },
                onDismiss: { gate?.dismissSetupForSession() }
            )
        } else if let unlock {
            UnlockRouteView(
                phrase: unlock,
                session: startup.session,
                link: link,
                onDismiss: gate?.state == .unlockNeeded ? { gate?.dismissSetupForSession() } : nil
            )
        } else if let vaults = Self.shownVaults(vaults, in: model.state) {
            VaultListView(model: vaults)
        } else {
            LaunchView()
                .preference(key: SignOutHostedKey.self, value: true)
        }
    }

    /// Everything before a registered session: the welcome pages, the choice
    /// between this iPhone and sync, the local vault, and sign-in.
    @ViewBuilder
    private func entry(_ model: SignInViewModel) -> some View {
        switch EntryRoute.decide(
            state: model.state,
            welcomeSeen: welcomeSeen,
            wantsSignIn: wantsSignIn,
            localVaultId: localVaultId
        ) {
        case .welcome:
            WelcomeView(onFinish: { welcomeSeen = true }, onSignIn: {
                welcomeSeen = true
                wantsSignIn = true
                Telemetry.shared.track(
                    .onboardingCompleted, surface: .onboarding, action: "returning", result: .success
                )
            })
            #if DEBUG
            .onAppear { WidgetFixture.chooseLocalVault() }
            #endif
        case .choice:
            StartChoiceView(
                onLocal: {
                    LocalVaultStore().create()
                    Telemetry.shared.track(.onboardingCompleted, surface: .onboarding, action: "new", result: .success)
                },
                onSync: {
                    wantsSignIn = true
                    Telemetry.shared.track(
                        .onboardingCompleted, surface: .onboarding, action: "returning", result: .success
                    )
                }
            )
            #if DEBUG
            .onAppear { WidgetFixture.chooseLocalVault() }
            #endif
        case let .signIn(canGoBack):
            SignInView(model: model, onBack: canGoBack ? { wantsSignIn = false } : nil)
        case .local:
            if let localVaults {
                VaultListView(model: localVaults)
                    .environment(\.startSignIn, { wantsSignIn = true })
            } else {
                LaunchView().onAppear { localVaults = startup.localVaultModel() }
            }
        }
    }

    /// Expiry retains an unlocked vault and its keys. Sign-out and revocation
    /// must hide the vault in the very render in which those keys are gone.
    static func shownVaults(_ vaults: VaultSelectionViewModel?, in state: AuthState) -> VaultSelectionViewModel? {
        if state == .registered { return vaults }
        guard state == .sessionExpired, let vaults else { return nil }
        switch vaults.phase {
        case .loading, .opening, .opened, .failedToOpen: return vaults
        case .choosing, .empty, .unreadable, .offline: return nil
        }
    }

    /// Sets up or tears down the registered session's gate and models.
    private func route(for state: AuthState) {
        guard state == .registered else {
            if everSignedIn && localVaultId == nil {
                wantsSignIn = true
            }
            if state == .revoked || state == .signedOut { reconnecting = false }
            gate = nil
            unlock = nil
            link = nil
            if state == .sessionExpired, !startup.hasPendingRecovery {
                if vaults == nil { vaults = startup.vaultModel(for: state) }
                if vaults == nil, localVaultId != nil {
                    vaults = startup.localVaultModel()
                }
                vaults?.pauseSync()
                vaultsAllowSync = nil
            } else {
                vaults = nil
                vaultsAllowSync = nil
            }
            setup = nil
            let billing = StoreKitBilling.shared
            billing.entitlementChanged = nil
            billing.account = nil
            return
        }
        reconnecting = false
        // Signed in: the local vault now lives inside the signed-in session.
        everSignedIn = true
        wantsSignIn = false
        localVaults = nil
        ensureGate(for: state)
        syncPresentation(for: state)
    }

    private func ensureGate(for state: AuthState) {
        guard gate == nil, let created = startup.encryptionGate(for: state) else { return }
        gate = created
        let billing = StoreKitBilling.shared
        billing.entitlementChanged = { [weak created] status in
            created?.receiveStoreKitBilling(status)
        }
        if let session = startup.session {
            billing.account = SessionBillingAccount(session: session)
        }
        billing.start()
    }

    /// Reconciles the held view models with `gate.presentation`.
    ///
    /// Models are held rather than re-minted on every render, because each owns
    /// work in progress: a phrase half-typed, a vault half-opened. The vault
    /// model is built only when `gate.presentation` is `.vaults`, never beside
    /// a pending setup or unlock screen.
    private func syncPresentation(for state: AuthState) {
        guard state == .registered, let gate else { return }
        switch gate.presentation {
        case .checking:
            setup = nil
            unlock = nil
            link = nil
            vaults = nil
            vaultsAllowSync = nil
        case .verificationRequired:
            setup = nil
            unlock = nil
            link = nil
            vaults = nil
            vaultsAllowSync = false
        case let .setup(planName):
            unlock = nil
            link = nil
            vaults = nil
            vaultsAllowSync = nil
            if setup == nil {
                setup = startup.accountSetupModel(for: state, planName: planName)
            }
        case .unlock:
            setup = nil
            vaults = nil
            vaultsAllowSync = nil
            if unlock == nil {
                unlock = startup.unlockModel(for: state)
                link = startup.linkModel(for: state)
                unlock?.onRecoveryFailure = { [weak gate] in gate?.checkRecovery() }
                link?.onRecoveryFailure = { [weak gate] in gate?.checkRecovery() }
            }
        case let .vaults(allowsSync):
            setup = nil
            unlock = nil
            link = nil
            let cached = gate.state == .offlineConfirmed
            if vaults?.preferCachedVault != cached || vaultsAllowSync != allowsSync {
                vaults = allowsSync
                    ? startup.vaultModel(for: state)
                    : startup.signedInLocalVaultModel(for: state)
                vaults?.preferCachedVault = cached
                vaultsAllowSync = allowsSync
            }
        }
    }
}

struct VerificationRetryView: View {
    let gate: EncryptionGateCoordinator
    private var recovery: Bool { gate.state == .recoveryRequired }

    var body: some View {
        NoticeScreen(
            symbol: "wifi.exclamationmark",
            title: recovery
                ? String(localized: "Check status")
                : String(localized: "Connect to the internet to load your vaults"),
            detail: recovery
                ? String(localized: "Could not cancel the reset. Check the status and try again.")
                : String(localized: "Nothing was changed on your account. Try again when you have a connection.")
        ) {
            Button("Try again") { Task { await gate.refreshIfNeeded(force: true) } }
                .memryPrimaryAction()
        }
    }
}

struct AccountResetNotice: ViewModifier {
    let session: (any AuthSessionProtocol)?
    let vaultsAllowSync: Bool?
    var onVaultCreated: ((String) -> Void)?
    @Environment(\.scenePhase) private var scenePhase
    @State private var showCloudReset = false

    func body(content: Content) -> some View {
        content
            .task(id: scenePhase == .active ? vaultsAllowSync : nil) {
                guard let vaultsAllowSync, let session else {
                    showCloudReset = false
                    return
                }
                do {
                    guard scenePhase == .active, !showCloudReset else { return }
                    let status = try await session.cloudResetStatus()
                    guard !Task.isCancelled else { return }
                    switch status {
                    case .scheduled, .deleting: showCloudReset = true
                    case .needsVault, .completed: showCloudReset = vaultsAllowSync
                    case .none: break
                    }
                } catch {
                    Log.auth.notice("cloud reset status unavailable")
                }
            }
            .sheet(isPresented: $showCloudReset) {
                if let session, let vaultsAllowSync {
                    CloudResetView(
                        session: session, onLink: nil, allowsSync: vaultsAllowSync, onVaultCreated: onVaultCreated
                    )
                }
            }
    }
}

/// The screen for a build that cannot reach a server at all.
///
/// A system `ContentUnavailableView` rather than a hand-built one: dynamic
/// type, RTL mirroring and the accessibility grouping come from the platform,
/// and there is nothing here worth reimplementing to own.
private struct AuthUnavailableView: View {
    let error: UserFacingError

    var body: some View {
        NoticeScreen(
            symbol: "exclamationmark.triangle",
            title: error.title,
            // `DESIGN.md`: an error the user cannot act on still gets a second
            // sentence. A mapped error without guidance has none to give, so
            // this one says the only thing that is true on every screen that
            // can show it — nothing on the phone was touched.
            detail: error.guidance
                ?? String(localized: "Nothing on this \(ThisDevice.noun) was changed. Open Memry again later.")
        ) {
            EmptyView()
        }
    }
}
