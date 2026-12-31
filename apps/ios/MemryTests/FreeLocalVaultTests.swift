import Foundation
import MemryCore
import Testing

@testable import Memry

// The free path: which screen a phone with no session shows, the local
// vault's persistence, attaching it after sign-in, and the billing mapping.

private func isolatedStore() -> LocalVaultStore {
    LocalVaultStore(defaults: UserDefaults(suiteName: "local-vault-\(UUID().uuidString)")!)
}

private struct ListedVaults: VaultRegistry {
    let rows: [VaultSummary]
    func vaults() async throws -> [VaultSummary] { rows }
}

private func status(plan: String, status: String, store: String? = nil, expiresAt: Int64? = nil) -> BillingStatus {
    BillingStatus(
        email: "a@b.c", plan: plan, status: status, cadence: "annual",
        storageLimit: 0, storageUsed: 0, maxFileSize: 0, maxVaults: 1, versionHistoryDays: 30,
        expiresAt: expiresAt, store: store, manageUrl: nil, willRenew: nil, appAccountToken: nil,
        canManageBilling: nil
    )
}

@Suite("Free local vault")
struct FreeLocalVaultTests {
    // MARK: - Routing

    @Test("a signed-out phone with a local vault opens it")
    func localVaultOpensWithoutSession() {
        let route = EntryRoute.decide(state: .signedOut, welcomeSeen: true, wantsSignIn: false, localVaultId: "v1")
        #expect(route == .local("v1"))
    }

    @Test("first launch shows welcome; a seen welcome shows the choice")
    func welcomeThenChoice() {
        #expect(EntryRoute.decide(state: .signedOut, welcomeSeen: false, wantsSignIn: false, localVaultId: nil) == .welcome)
        #expect(EntryRoute.decide(state: .signedOut, welcomeSeen: true, wantsSignIn: false, localVaultId: nil) == .choice)
    }

    @Test("asking to sign in wins over the local vault, with a way back")
    func signInFromLocal() {
        let route = EntryRoute.decide(state: .signedOut, welcomeSeen: true, wantsSignIn: true, localVaultId: "v1")
        #expect(route == .signIn(canGoBack: true))
    }

    @Test("a sign-in in progress has no back")
    func signInInProgress() {
        let route = EntryRoute.decide(state: .awaitingOtp(email: "a@b.c"), welcomeSeen: true, wantsSignIn: true, localVaultId: "v1")
        #expect(route == .signIn(canGoBack: false))
    }

    // MARK: - Persistence

    @Test("the local vault id is minted once, lowercase, and kept")
    func choicePersists() {
        let store = isolatedStore()
        #expect(store.id == nil)
        let first = store.create()
        #expect(first == first.lowercased())
        #expect(UUID(uuidString: first) != nil)
        #expect(store.create() == first)
        #expect(store.id == first)
        #expect(store.isUnattached(first))
    }

    @Test("the local registry lists exactly the local vault")
    func localRegistry() async throws {
        let store = isolatedStore()
        #expect(try await LocalVaultRegistry(store: store).vaults().isEmpty)
        let id = store.create()
        let rows = try await LocalVaultRegistry(store: store).vaults()
        #expect(rows.map(\.id) == [id])
    }

    @Test("a new local vault is named for the device that created it; an older one keeps \"iPhone\"")
    func vaultNameFollowsDevice() async throws {
        let defaults = UserDefaults(suiteName: "local-vault-\(UUID().uuidString)")!
        let pad = LocalVaultStore(defaults: defaults, deviceNoun: "iPad")
        let id = pad.create()
        #expect(pad.name == "iPad")
        #expect(LocalVaultStore(defaults: defaults, deviceNoun: "iPhone").name == "iPad")

        let session = FakeAuthSession(from: .registered)
        _ = await LocalVaultAttach(session: session, store: pad, isEmpty: { _ in false }).run(accountVaults: [])
        #expect(session.calls.contains(.registerVault(id, "iPad")))

        // A vault an older build created stored only its id.
        let older = UserDefaults(suiteName: "local-vault-\(UUID().uuidString)")!
        older.set("v-old", forKey: "localVault.id")
        let read = LocalVaultStore(defaults: older, deviceNoun: "iPad")
        #expect(read.name == "iPhone")
        #expect(try await LocalVaultRegistry(store: read).vaults().map(\.name) == ["iPhone"])
        #expect(read.create() == "v-old")
        #expect(read.name == "iPhone")
        #expect(older.string(forKey: "localVault.name") == nil)
    }

    @Test("the name is stored before the id, so anything that sees the id reads the name")
    func nameLandsBeforeId() {
        let defaults = UserDefaults(suiteName: "local-vault-\(UUID().uuidString)")!
        let store = LocalVaultStore(defaults: defaults, deviceNoun: "iPad")
        final class Seen: @unchecked Sendable { var names: [String?] = [] }
        let seen = Seen()
        let token = NotificationCenter.default.addObserver(
            forName: UserDefaults.didChangeNotification, object: defaults, queue: nil
        ) { _ in
            if defaults.string(forKey: "localVault.id") != nil {
                seen.names.append(defaults.string(forKey: "localVault.name"))
            }
        }
        defer { NotificationCenter.default.removeObserver(token) }

        store.create()

        #expect(!seen.names.isEmpty)
        #expect(seen.names.allSatisfy { $0 == "iPad" })
    }

    // MARK: - Attach

    @Test("signing in registers the local vault once, then lists it from the account")
    func attachRegistersOnce() async throws {
        let store = isolatedStore()
        let id = store.create()
        let session = FakeAuthSession(from: .registered)
        let account = VaultSummary(id: id, name: "iPhone", encryptedName: nil, nameNonce: nil)
        let registry = AttachingVaultRegistry(
            inner: ListedVaults(rows: [account]),
            attach: LocalVaultAttach(session: session, store: store, isEmpty: { _ in true })
        )

        let first = try await registry.vaults()
        let second = try await registry.vaults()

        #expect(session.calls.filter { if case .registerVault = $0 { true } else { false } }
            == [.registerVault(id, store.name)])
        #expect(store.isAttached)
        #expect(first.map(\.id) == [id])
        #expect(second.map(\.id) == [id])
    }

    @Test("an account with no vaults gets a local vault: registered with a plan, listed and local without one", arguments: [true, false])
    func emptyAccountGetsLocalVault(hasPlan: Bool) async throws {
        let store = isolatedStore()
        store.membership = "before"
        let session = FakeAuthSession(from: .registered)
        if !hasPlan {
            session.failRegisterVault(with: ApiError.PaymentRequired(code: nil, message: "no plan"))
        }
        let registry = AttachingVaultRegistry(
            inner: ListedVaults(rows: []),
            attach: LocalVaultAttach(session: session, store: store, isEmpty: { _ in true })
        )

        let rows = try await registry.vaults()

        let id = try #require(store.id)
        #expect(rows.map(\.id) == [id])
        #expect(session.calls.filter { if case .registerVault = $0 { true } else { false } }
            == [.registerVault(id, store.name)])
        #expect(store.isAttached == hasPlan)
        #expect(store.membership == (hasPlan ? "before:\(id)" : "before"))
    }

    @Test("local-only startup cannot reopen the previous account's attached vault")
    func localAfterAccountSwitch() async throws {
        let store = isolatedStore()
        let previous = store.create()
        store.membership = "account-a"
        let attach = LocalVaultAttach(session: FakeAuthSession(from: .registered), store: store, isEmpty: { _ in false })
        try #require(await attach.run(accountVaults: []) == .attached)

        let signedOut = try await LocalVaultRegistry(store: store).vaults()
        #expect(signedOut.isEmpty)
        let registry = EnsuringLocalVaultRegistry(store: store)
        let rows = try await registry.vaults()
        let opened = try #require(VaultAutoOpen.pick(rows, last: previous, local: store))
        #expect(opened.id != previous)
        #expect(store.isUnattached(opened.id))
        #expect(try await registry.vaults().map(\.id) == [opened.id])
        #expect(store.membership == "account-a:\(previous)")
    }

    @Test("no plan keeps the vault local and listed, and nothing is lost")
    func paymentRequiredKeepsLocal() async throws {
        let store = isolatedStore()
        let id = store.create()
        let session = FakeAuthSession(from: .registered)
        session.failRegisterVault(with: ApiError.PaymentRequired(code: nil, message: "no plan"))
        let other = VaultSummary(id: "account-vault", name: "Mac", encryptedName: nil, nameNonce: nil)
        let attach = LocalVaultAttach(session: session, store: store, isEmpty: { _ in false })

        #expect(await attach.run(accountVaults: [other]) == .needsPlan)
        let rows = try await AttachingVaultRegistry(inner: ListedVaults(rows: [other]), attach: attach).vaults()

        #expect(!store.isAttached)
        #expect(store.id == id)
        #expect(store.isUnattached(id))
        #expect(rows.map(\.id) == ["account-vault", id])
    }

    @Test("an empty local vault is not added to an account that has vaults, and drops out of the list")
    func emptyLocalVaultIsNotAdded() async throws {
        let store = isolatedStore()
        store.create()
        let session = FakeAuthSession(from: .registered)
        let other = VaultSummary(id: "account-vault", name: "Mac", encryptedName: nil, nameNonce: nil)
        let registry = AttachingVaultRegistry(
            inner: ListedVaults(rows: [other]),
            attach: LocalVaultAttach(session: session, store: store, isEmpty: { _ in true })
        )

        let rows = try await registry.vaults()

        #expect(!session.calls.contains { if case .registerVault = $0 { true } else { false } })
        #expect(rows.map(\.id) == ["account-vault"])
        #expect(store.id == nil)
    }

    @Test("a local vault with content is still added to an account that has vaults")
    func editedLocalVaultIsAdded() async throws {
        let store = isolatedStore()
        let id = store.create()
        let session = FakeAuthSession(from: .registered)
        let other = VaultSummary(id: "account-vault", name: "Mac", encryptedName: nil, nameNonce: nil)
        let attach = LocalVaultAttach(session: session, store: store, isEmpty: { _ in false })

        #expect(await attach.run(accountVaults: [other]) == .attached)
        #expect(session.calls.filter { if case .registerVault = $0 { true } else { false } }
            == [.registerVault(id, store.name)])
    }

    @Test("PaymentRequired nested in AuthError still reads as needing a plan")
    func nestedPaymentRequired() {
        #expect(LocalVaultAttach.isPaymentRequired(AuthError.Api(source: .PaymentRequired(code: "SYNC_VAULT_LIMIT_EXCEEDED", message: ""))))
        #expect(!LocalVaultAttach.isPaymentRequired(ApiError.Unauthorized(code: "", message: "")))
    }

    // MARK: - Billing mapping

    @Test("each product id maps to its plan and period, and back")
    func productMapping() {
        #expect(StoreProduct.describe("com.memrynote.app.plus.monthly")! == (.plus, .monthly))
        #expect(StoreProduct.describe("com.memrynote.app.plus.annual")! == (.plus, .annual))
        #expect(StoreProduct.describe("com.memrynote.app.pro.monthly")! == (.pro, .monthly))
        #expect(StoreProduct.describe("com.memrynote.app.pro.annual")! == (.pro, .annual))
        #expect(StoreProduct.describe("com.memrynote.app.believer")! == (.believer, .lifetime))
        #expect(StoreProduct.describe("com.memrynote.app.other") == nil)
        for id in StoreProduct.all {
            let (plan, period) = StoreProduct.describe(id)!
            #expect(StoreProduct.id(plan: plan, period: period) == id)
        }
    }

    @Test("the account card follows session, plan and attach state")
    func cardStates() {
        #expect(AccountCardState.of(hasSession: false, billing: nil, vaultIsUnattached: true) == .local)
        #expect(AccountCardState.of(hasSession: true, billing: nil, vaultIsUnattached: true) == .needsPlan(email: nil))
        let free = status(plan: "free", status: "inactive")
        #expect(AccountCardState.of(hasSession: true, billing: free, vaultIsUnattached: false) == .free(email: "a@b.c"))
        let pro = status(plan: "pro", status: "active", store: "app_store")
        #expect(AccountCardState.of(hasSession: true, billing: pro, vaultIsUnattached: false) == .paid(pro))
    }

    @Test("an active web subscription hides the App Store purchase")
    func paddleHidesPurchase() {
        #expect(BillingFacts.hidesPurchase(status(plan: "pro", status: "active", store: "paddle")))
        #expect(!BillingFacts.hidesPurchase(status(plan: "pro", status: "active", store: "app_store")))
        #expect(!BillingFacts.hidesPurchase(status(plan: "pro", status: "canceled", store: "paddle")))
        #expect(BillingFacts.isActivationPending(status(plan: "pro", status: "inactive")))
    }

    @Test("linking sends a known-unpaid account to the plans, an unknown one to the server")
    func knownUnpaid() {
        #expect(BillingFacts.isKnownUnpaid(status(plan: "free", status: "inactive")))
        #expect(BillingFacts.isKnownUnpaid(status(plan: "pro", status: "inactive")))
        #expect(!BillingFacts.isKnownUnpaid(status(plan: "pro", status: "active")))
        #expect(!BillingFacts.isKnownUnpaid(nil))
    }

    /// The server's gate (`isPaidSyncEntitlementActive`) also refuses an
    /// `active` plan whose `expiresAt` has passed, so Account and Storage asked
    /// `GET /sync/storage` for it and got a 402 on every visit.
    @Test("an active plan past its expiry is known unpaid; one still running is not")
    func expiredPlanIsKnownUnpaid() {
        let past = Int64(Date.now.timeIntervalSince1970) - 60
        let future = Int64(Date.now.timeIntervalSince1970) + 86_400
        #expect(BillingFacts.isKnownUnpaid(status(plan: "plus", status: "active", expiresAt: past)))
        #expect(!BillingFacts.isKnownUnpaid(status(plan: "plus", status: "active", expiresAt: future)))
    }

    /// Every vault scope that opens submits the current entitlements again. A
    /// listener told each time reloaded a vault the account could not take,
    /// which opened a new scope, which submitted again, until the server 429'd.
    @Test("a resubmitted, unchanged entitlement is not news; a new plan is")
    @MainActor
    func unchangedEntitlementIsQuiet() {
        let billing = StoreKitBilling()
        var told: [String] = []
        billing.entitlementChanged = { told.append($0.plan) }
        billing.accepted(status(plan: "plus", status: "active"))
        billing.accepted(status(plan: "plus", status: "active"))
        billing.accepted(status(plan: "plus", status: "active"))
        #expect(told == ["plus"])
        billing.accepted(status(plan: "pro", status: "active"))
        #expect(told == ["plus", "pro"])
    }

    @Test("the web checkout carries the token in the fragment")
    func checkoutURL() {
        #expect(PlansLinks.checkout(token: "abc")?.absoluteString == "https://memrynote.com/account/sync?utm_source=app&utm_medium=ios&utm_campaign=checkout#token=abc")
    }
}
