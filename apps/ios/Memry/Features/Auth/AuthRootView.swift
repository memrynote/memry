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
    @AppStorage("localVault.id") private var localVaultId: String?
    /// The user asked to sign in from a screen that has something behind it.
    @State private var wantsSignIn = false
    /// The local vault's browse model, held so a re-render does not reopen it.
    @State private var localVaults: VaultSelectionViewModel?

    var body: some View {
        Group {
            switch startup.phase {
            case .starting:
                LaunchView()
            case let .ready(model):
                // T159. The account's own affordances, wrapped around whatever
                // is on screen: the way out under everything, the revoked
                // screen instead of everything.
                AccountShell(state: model.state, account: startup.account) {
                    if model.state == .registered {
                        registeredContent(for: model)
                    } else {
                        entry(model)
                    }
                }
                .environment(\.encryptionGate, gate)
                .onChange(of: model.state, initial: true) { _, state in
                    route(for: state)
                }
                .onChange(of: gate?.presentation) { _, _ in
                    syncPresentation(for: model.state)
                }
                .task(id: model.state == .registered) {
                    guard model.state == .registered else { return }
                    ensureGate(for: model.state)
                    await gate?.checkInitial()
                }
                .onChange(of: scenePhase) { _, phase in
                    guard phase == .active, model.state == .registered else { return }
                    Task { await gate?.refreshIfNeeded() }
                }
                // T155. The phrase screen's success is what ends it: the master
                // key is in the store, so §C.2's `Unlocking -> Unlocked` has
                // happened and the next question is which vault.
                .onChange(of: unlock?.isUnlocked ?? false) { _, unlocked in
                    guard unlocked else { return }
                    gate?.markUnlocked()
                    syncPresentation(for: model.state)
                }
                // T153/T154. A completed link ends the unlock step exactly as
                // a correct phrase does: the master key is in the store.
                .onChange(of: link?.isLinked ?? false) { _, linked in
                    guard linked else { return }
                    gate?.markUnlocked()
                    syncPresentation(for: model.state)
                }
            case let .unavailable(error):
                AuthUnavailableView(error: error)
            }
        }
        // In-app feedback sends through the session, signed in or not.
        .environment(\.feedbackSession, startup.session)
        .task { await startup.begin() }
    }

    @ViewBuilder
    private func registeredContent(for model: SignInViewModel) -> some View {
        if let setup {
            AccountSetupView(
                model: setup,
                onEstablished: {
                    self.setup = nil
                    gate?.markSetupCompleted()
                    syncPresentation(for: model.state)
                },
                onAlreadyConfigured: {
                    self.setup = nil
                    gate?.markAlreadyConfigured()
                    syncPresentation(for: model.state)
                },
                onDismiss: {
                    self.setup = nil
                    gate?.dismissSetupForSession()
                    syncPresentation(for: model.state)
                }
            )
        } else if let unlock {
            UnlockRouteView(
                phrase: unlock,
                link: link,
                onDismiss: gate?.setupDismissedForSession == true ? {
                    self.unlock = nil
                    self.link = nil
                    gate?.dismissSetupForSession()
                    syncPresentation(for: model.state)
                } : nil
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
                    localVaultId = LocalVaultStore().create()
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
            // Back only while signed out: there is nothing to return to when
            // a session expired into this screen.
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

    /// The signed-in vault list, only while the session is registered.
    ///
    /// `route(for:)` drops `vaults` in an `onChange`, one render after a
    /// sign-out publishes its state. In that render `AccountShell` swaps its
    /// branch, which rebuilt the vault shell: every store reopened against the
    /// keychain the sign-out had just emptied (`auth.malformedToken`) and the
    /// account screen called the server with no session.
    static func shownVaults(_ vaults: VaultSelectionViewModel?, in state: AuthState) -> VaultSelectionViewModel? {
        state == .registered ? vaults : nil
    }

    /// Sets up or tears down the registered session's gate and models.
    private func route(for state: AuthState) {
        guard state == .registered else {
            // "Sign in again" on an expired session signs out first. The
            // sign-in form is what the user asked for, not the welcome pages
            // or a local vault.
            if state == .sessionExpired { wantsSignIn = true }
            gate = nil
            unlock = nil
            link = nil
            vaults = nil
            vaultsAllowSync = nil
            setup = nil
            let billing = StoreKitBilling.shared
            billing.gateEntitlementChanged = nil
            billing.account = nil
            return
        }
        // Signed in: the local vault now lives inside the signed-in session.
        wantsSignIn = false
        localVaults = nil
        ensureGate(for: state)
        syncPresentation(for: state)
    }

    private func ensureGate(for state: AuthState) {
        guard gate == nil, let created = startup.encryptionGate(for: state) else { return }
        gate = created
        let billing = StoreKitBilling.shared
        if let session = startup.session {
            billing.account = SessionBillingAccount(session: session)
        }
        billing.gateEntitlementChanged = { [weak created] status in
            created?.applyBilling(status)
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
            }
        case let .vaults(allowsSync):
            setup = nil
            unlock = nil
            link = nil
            if vaults == nil || vaultsAllowSync != allowsSync {
                vaults = allowsSync
                    ? startup.vaultModel(for: state)
                    : startup.signedInLocalVaultModel(for: state)
                vaultsAllowSync = allowsSync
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
            detail: error.guidance ?? "Nothing on this \(ThisDevice.noun) was changed. Open Memry again later."
        ) {
            EmptyView()
        }
    }
}
