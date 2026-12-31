import Foundation
import MemryCore
import SwiftUI
import Testing

@testable import Memry

// The routing rule a fresh signup broke, pinned in the one place it can be
// pinned without a running app: the source.
//
// `AuthRootView.route(for:)` decides which of four screens a registered device
// sees. The bug was not in the decision — the setup model was built correctly —
// but in what was built *beside* it: the vault list was minted in the same pass
// and the body renders it first, so a brand-new account was shown "No vaults
// yet" while its recovery phrase sat one branch away, never reached.
//
// A rendered-view test cannot catch that: both screens exist and SwiftUI simply
// picks the first. What catches it is the invariant the fix added — the vault
// model is built only when no earlier screen is pending — so that invariant is
// what this reads.

@Suite("Auth routing")
struct AuthRouteTests {
    private static var source: String? {
        let path = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("Memry/Features/Auth/AuthRootView.swift")
        return try? String(contentsOf: path, encoding: .utf8)
    }

    static var readable: Bool { source != nil }

    @Test(
        "the vault list is only built when the encryption gate resolves to vaults",
        .enabled(if: readable, "the checkout is not present on a device")
    )
    func vaultsWaitForTheScreensAboveThem() throws {
        let source = try #require(Self.source)
        #expect(
            source.contains("case let .vaults(allowsSync):"),
            "vaults must only be constructed from the encryption gate's .vaults presentation"
        )
        let checkingBranch = [
            "case .checking:",
            "            setup = nil",
            "            unlock = nil",
            "            link = nil",
            "            vaults = nil"
        ].joined(separator: "\n")
        #expect(
            source.contains(checkingBranch),
            "the checking phase must hold no vault or modal models until billing and key state resolve"
        )
    }

    @Test(
        "setup and unlock presentations tear down any active vault model",
        .enabled(if: readable, "the checkout is not present on a device")
    )
    func setupAndUnlockClearVaults() throws {
        let source = try #require(Self.source)
        let setupBranch = [
            "case let .setup(planName):",
            "            unlock = nil",
            "            link = nil",
            "            vaults = nil"
        ].joined(separator: "\n")
        #expect(source.contains(setupBranch))
        #expect(source.contains("case .unlock:\n            setup = nil\n            vaults = nil"))
    }

    @Test(
        "local-only and synced vault models are chosen strictly by allowsSync",
        .enabled(if: readable, "the checkout is not present on a device")
    )
    func vaultModelFollowsAllowsSync() throws {
        let source = try #require(Self.source)
        let syncSwitch = [
            "allowsSync",
            "                    ? startup.vaultModel(for: state)",
            "                    : startup.signedInLocalVaultModel(for: state)"
        ].joined(separator: "\n")
        #expect(
            source.contains(syncSwitch),
            "sync must remain disabled unless the encryption gate resolved to allowsSync == true"
        )
    }

    @Test(
        "H3: UnlockRouteView offers Not now whenever the gate is in .unlockNeeded",
        .enabled(if: readable, "the checkout is not present on a device")
    )
    func unlockRouteOffersDismissWhenUnlockNeeded() throws {
        let source = try #require(Self.source)
        #expect(source.contains("onDismiss: gate?.state == .unlockNeeded ? { gate?.dismissSetupForSession() } : nil"))
        #expect(!source.contains("gate?.setupDismissedForSession == true"))
    }

    @Test(
        "L1 & Quality 1.3: VaultListView reloads on model swap and VaultSettingsScope does not double-subscribe StoreKit",
        .enabled(if: readable, "the checkout is not present on a device")
    )
    func vaultListTaskIdAndSingleStoreKitSubscriber() throws {
        let memryRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("Memry/Features")
        let vaultListSource = try String(
            contentsOf: memryRoot.appendingPathComponent("Vaults/VaultListView.swift"),
            encoding: .utf8
        )
        #expect(vaultListSource.contains(".task(id: ObjectIdentifier(model)) { await model.load() }"))

        let scopeSource = try String(
            contentsOf: memryRoot.appendingPathComponent("Settings/VaultSettingsScope.swift"),
            encoding: .utf8
        )
        #expect(!scopeSource.contains("StoreKitBilling"))
        #expect(scopeSource.contains("encryptionGate?.storeKitRevision"))
    }

    @MainActor
    @Test("a scheduled reset still opens on a signed-in local-only phone after its plan expires")
    func localOnlyResetNotice() async throws {
        let session = FakeAuthSession(from: .registered)
        session.scriptVaults(.success([]), reset: .scheduled(requestId: "pending", deleteAt: 4_102_444_800))
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        let host = UIHostingController(rootView: Color.clear
            .modifier(AccountResetNotice(session: session, vaultsAllowSync: false) { _ in
                Issue.record("Local-only mode must not create a synced vault")
            })
            .environment(\.scenePhase, .active))
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        try await wait { host.presentedViewController != nil }
        #expect(host.presentedViewController != nil)
    }

    /// A registry and opener that are never called: the list is only shown,
    /// not loaded.
    private struct Unused: VaultRegistry, VaultOpening {
        func vaults() async throws -> [VaultSummary] { [] }
        func open(_ vaultId: String) async throws -> Vault { Vault(noHandle: Vault.NoHandle()) }
    }

    /// A sign-out publishes `signedOut` one render before `route(for:)` drops
    /// the vault model. The account shell changes branch in that render, so a
    /// vault list still shown there was rebuilt: its stores reopened against
    /// the keychain the sign-out had just emptied (`auth.malformedToken`).
    @MainActor
    @Test("sign-out and revocation immediately hide the vault list")
    func vaultsLeaveWithTheSession() {
        let vaults = VaultSelectionViewModel(
            registry: Unused(),
            opener: SharedVaultOpener(inner: Unused()),
            snapshot: LaunchSnapshot(defaults: UserDefaults(suiteName: "auth-route-\(UUID().uuidString)")!)
        )
        #expect(AuthRootView.shownVaults(vaults, in: .registered) === vaults)
        for state: AuthState in [.signedOut, .revoked] {
            #expect(AuthRootView.shownVaults(vaults, in: state) == nil, "\(state)")
        }
    }
}
