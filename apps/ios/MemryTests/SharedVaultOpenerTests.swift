import Foundation
import MemryCore
import Synchronization
import Testing

@testable import Memry

// #4934. One handle and one filler per vault per process, whoever opens it.
//
// Every open below goes through the production `CoreVaultOpener` over a temp
// root, with the recording filesystem `VaultOpeningTests` uses, so "one open"
// is counted where the database is opened and the sidecar sweep is the real
// one.

/// The production opener, counted, and optionally held until the test lets
/// the first open finish.
final class CountingOpener: VaultOpening, @unchecked Sendable {
    private let inner: any VaultOpening
    private let state: Mutex<(calls: Int, held: Bool)>

    init(_ inner: any VaultOpening, held: Bool = false) {
        self.inner = inner
        state = Mutex((0, held))
    }

    var calls: Int { state.withLock { $0.calls } }

    func letGo() { state.withLock { $0.held = false } }

    func open(_ vaultId: String) async throws -> Vault {
        state.withLock { $0.calls += 1 }
        while state.withLock({ $0.held }) { await Task.yield() }
        return try await inner.open(vaultId)
    }
}

/// A filler that counts the sync passes run through it.
final class PassFiller: VaultFilling, @unchecked Sendable {
    private let count = Mutex(0)
    var passes: Int { count.withLock { $0 } }

    func isFirstSyncComplete() async throws -> Bool { true }
    func firstSync(
        progress: @escaping @MainActor @Sendable (SyncProgress) -> Void
    ) async throws -> FirstSyncSummary { .none }
    func pullNoteBody(noteId: String) async throws -> BodyFetchSummary {
        BodyFetchSummary(updates: 0, baselines: 0, stopped: false)
    }

    func syncNow() async throws -> SyncPassSummary {
        count.withLock { $0 += 1 }
        return SyncPassSummary(pulled: 0, deleted: 0, bodies: 0, pushed: 0, rejected: 0, pending: 0)
    }
}

final class TallyMint: VaultFillerMinting, @unchecked Sendable {
    private let count = Mutex(0)
    var minted: Int { count.withLock { $0 } }

    func filler(for vault: Vault, named name: String) async throws -> any VaultFilling {
        count.withLock { $0 += 1 }
        return PassFiller()
    }
}

/// `errSecInteractionNotAllowed` on every read: a phone not unlocked since boot.
private struct LockedItems: KeychainItemStore {
    func copy(query: [String: Any]) -> (status: OSStatus, data: Data?) { (errSecInteractionNotAllowed, nil) }
    func add(attributes: [String: Any]) -> OSStatus { errSecInteractionNotAllowed }
    func update(query: [String: Any], attributes: [String: Any]) -> OSStatus { errSecInteractionNotAllowed }
    func delete(query: [String: Any]) -> OSStatus { errSecInteractionNotAllowed }
}

private struct ListedVaults: VaultRegistry {
    let rows: [VaultSummary]
    func vaults() async throws -> [VaultSummary] { rows }
}

/// The real keychain adapter over scripted items.
func testKeychain(_ items: any KeychainItemStore) -> Keychain {
    Keychain(emitter: CoreEventEmitter { _ in }, items: items)
}

/// One temp root, the counted production opener, and the shared one over it.
@MainActor
struct OpenerFixture {
    let attributes = RecordingFileAttributes()
    let root: URL
    let counting: CountingOpener
    let shared: SharedVaultOpener
    let suite = "shared-opener-\(UUID().uuidString)"
    let defaults: UserDefaults
    let snapshot: LaunchSnapshot
    let local: LocalVaultStore
    let keyConfirmation: AccountKeyConfirmationStore
    let summary = VaultSummary(id: "s4934-0123456789abcdef", name: "Work")
    /// A keychain holding a master key, behind the opener and the background entry.
    let items = SeededKeychainItems(seed: ["master-key": String(repeating: "k", count: 32)])

    init(held: Bool = false) {
        root = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("s4934-\(UUID().uuidString)", isDirectory: true)
        let files = VaultFiles(emitter: CoreEventEmitter { _ in }, attributes: attributes, root: root)
        let executor = CoreExecutor(label: "s4934-tests")
        // The production chain: the device identity, then the open.
        let chain = IdentityEnsuringOpener(
            inner: CoreVaultOpener(files: files, executor: executor),
            secureStore: testKeychain(items),
            executor: executor
        )
        counting = CountingOpener(chain, held: held)
        shared = SharedVaultOpener(inner: counting, files: files)
        // swiftlint:disable:next force_unwrapping
        defaults = UserDefaults(suiteName: suite)!
        snapshot = LaunchSnapshot(defaults: defaults)
        local = LocalVaultStore(defaults: defaults, deviceNoun: "iPhone")
        keyConfirmation = AccountKeyConfirmationStore(defaults: defaults)
        let verifier = try? accountKeyVerifier(masterKey: Data(String(repeating: "k", count: 32).utf8))
        keyConfirmation.markConfirmed(keyVerifier: verifier, accountEmail: "owner@example.com")
    }

    var id: String { summary.id }

    /// Records `summary` as the last opened vault bound to this fixture's keychain.
    func recordVerifiedLastVault(_ summary: VaultSummary? = nil) {
        let target = summary ?? self.summary
        let verifier = LaunchSnapshot.verifier(for: target.id, store: testKeychain(items))
        snapshot.vaultOpened(target, verifier: verifier)
    }

    /// The background entry, over a keychain that holds a master key.
    func background(
        mint: (any VaultFillerMinting)?,
        items: (any KeychainItemStore)? = nil,
        keyConfirmation: AccountKeyConfirmationStore? = nil
    ) -> BackgroundVaultOpen {
        BackgroundVaultOpen(
            opener: shared,
            mint: mint,
            secureStore: testKeychain(items ?? self.items),
            local: local,
            snapshot: snapshot,
            keyConfirmation: keyConfirmation ?? self.keyConfirmation
        )
    }
}

@MainActor
@Suite("#4934 one handle per vault", .serialized)
struct SharedVaultOpenerTests {
    @Test("concurrent opens of one id share one open and one filler")
    func concurrentOpensShareOne() async throws {
        let fixture = OpenerFixture()
        let mint = TallyMint()
        async let first = fixture.shared.open(fixture.id, named: "", mint: mint)
        async let second = fixture.shared.open(fixture.id, named: "", mint: mint)
        let (one, two) = try await (first, second)

        #expect(one.vault === two.vault)
        #expect(one.filler as AnyObject === two.filler as AnyObject)
        #expect(fixture.counting.calls == 1)
        #expect(mint.minted == 1)
    }

    /// The launch #4933 measured: the shell opens the vault while a background
    /// entry's open is still inside `CoreVaultOpener`.
    @Test("the shell's open racing a background open gets the same handle and filler")
    func theShellJoinsTheBackgroundOpen() async throws {
        let fixture = OpenerFixture(held: true)
        fixture.recordVerifiedLastVault()
        let mint = TallyMint()
        let model = VaultSelectionViewModel(
            registry: ListedVaults(rows: [fixture.summary]),
            opener: fixture.shared,
            mint: mint,
            snapshot: fixture.snapshot
        )

        async let background = fixture.background(mint: mint).open(state: .registered)
        while fixture.counting.calls == 0 { await Task.yield() }
        async let shell: Void = model.load()
        // `.opening` is set on the main actor right before the shell asks the
        // shared opener, so from here the shell is waiting on the same open.
        while model.phase != .opening(fixture.summary) { await Task.yield() }
        fixture.counting.letGo()
        let opened = try #require(await background)
        await shell

        #expect(model.phase == .opened(fixture.summary))
        #expect(model.vault === opened.vault)
        #expect(model.filler as AnyObject === opened.filler as AnyObject)
        #expect(fixture.counting.calls == 1)
        #expect(mint.minted == 1)
        #expect(fixture.attributes.protectionHistory.contains("data.db-wal"))
    }

    @Test("a released vault reopens through CoreVaultOpener and sweeps its new sidecars")
    func releaseThenOpenSweepsAgain() async throws {
        let fixture = OpenerFixture()
        do {
            let opened = try await fixture.shared.open(fixture.id, named: "", mint: nil)
            let again = try await fixture.shared.open(fixture.id, named: "", mint: nil)
            #expect(again.vault === opened.vault)
            #expect(fixture.counting.calls == 1)
            fixture.shared.release(opened.lease)
            #expect(fixture.shared.holds(fixture.id))
            // Nothing else holds it now, so the release closes the database
            // and SQLite removes `-wal` and `-shm`.
            fixture.shared.release(again.lease)
        }
        fixture.attributes.clearHistory()
        let reopened = try await fixture.shared.open(fixture.id, named: "", mint: nil)

        #expect(fixture.counting.calls == 2)
        #expect(fixture.attributes.protectionHistory.contains("data.db-wal"))
        #expect(fixture.attributes.protectionHistory.contains("data.db-shm"))
        _ = reopened
    }

    @Test("a background open leaves the launch snapshot as it was")
    func theBackgroundOpenWritesNoSnapshot() async throws {
        let fixture = OpenerFixture()
        fixture.recordVerifiedLastVault()
        let before = fixture.defaults.persistentDomain(forName: fixture.suite) as NSDictionary?

        let opened = await fixture.background(mint: TallyMint()).open(state: .registered)

        #expect(opened != nil)
        #expect(fixture.defaults.persistentDomain(forName: fixture.suite) as NSDictionary? == before)
    }

    @Test("a locked keychain opens nothing")
    func aLockedKeychainOpensNothing() async {
        let fixture = OpenerFixture()
        fixture.recordVerifiedLastVault()
        let mint = TallyMint()

        let opened = await fixture.background(mint: mint, items: LockedItems()).open(state: .registered)

        #expect(opened == nil)
        #expect(fixture.counting.calls == 0)
        #expect(mint.minted == 0)
        #expect(!fixture.shared.holds(fixture.id))
    }

    @Test(
        "an account vault opens only for a registered session",
        arguments: [AuthState?.none, .signedOut, .sessionExpired]
    )
    func aSignedOutAccountOpensNothing(state: AuthState?) async {
        let fixture = OpenerFixture()
        fixture.recordVerifiedLastVault()

        let opened = await fixture.background(mint: TallyMint()).open(state: state)

        #expect(opened == nil)
        #expect(fixture.counting.calls == 0)
    }

    @Test("no vault opened before means nothing to open")
    func noLastVaultOpensNothing() async {
        let fixture = OpenerFixture()
        #expect(await fixture.background(mint: TallyMint()).open(state: .registered) == nil)
        #expect(fixture.counting.calls == 0)
    }

    @Test("the local vault opens signed out, with no filler")
    func theLocalVaultOpensWithNoFiller() async throws {
        let fixture = OpenerFixture()
        let localId = fixture.local.create()
        let summary = try #require(fixture.local.summary)
        fixture.snapshot.vaultOpened(summary)
        let mint = TallyMint()

        let background = fixture.background(mint: mint, items: SeededKeychainItems())
        let opened = try #require(await background.open(state: .signedOut))

        #expect(opened.filler == nil)
        #expect(mint.minted == 0)
        #expect(fixture.shared.holds(localId))
    }

    @Test("C2: background open refuses to mint a sync filler when the local key is unconfirmed or mismatched")
    func backgroundOpenRefusesSyncWhenKeyUnconfirmed() async throws {
        let fixture = OpenerFixture()
        fixture.recordVerifiedLastVault()
        let mint = TallyMint()

        // Unconfirmed key (stale legacy free key): opens locally with no sync filler.
        let unconfirmed = AccountKeyConfirmationStore(
            defaults: try #require(UserDefaults(suiteName: "bg-unconfirmed-\(UUID().uuidString)"))
        )
        let openedUnconfirmed = try #require(
            await fixture.background(mint: mint, keyConfirmation: unconfirmed).open(state: .registered)
        )
        #expect(openedUnconfirmed.filler == nil)
        #expect(mint.minted == 0)
        openedUnconfirmed.end()

        // Mismatched verifier: also refuses sync filler.
        let mismatched = AccountKeyConfirmationStore(
            defaults: try #require(UserDefaults(suiteName: "bg-mismatch-\(UUID().uuidString)"))
        )
        mismatched.markConfirmed(
            keyVerifier: try accountKeyVerifier(masterKey: Data(repeating: 0x01, count: 32)),
            accountEmail: "owner@example.com"
        )
        let openedMismatched = try #require(
            await fixture.background(mint: mint, keyConfirmation: mismatched).open(state: .registered)
        )
        #expect(openedMismatched.filler == nil)
        #expect(mint.minted == 0)
        openedMismatched.end()

        let legacy = AccountKeyConfirmationStore(
            defaults: try #require(UserDefaults(suiteName: "bg-legacy-\(UUID().uuidString)"))
        )
        legacy.markConfirmed(keyVerifier: try #require(fixture.keyConfirmation.confirmedVerifier))
        let held = await fixture.background(mint: mint, keyConfirmation: legacy).open(state: .registered)
        #expect(held == nil)
        #expect(mint.minted == 0)
        held?.end()

        // Confirmed key matching keychain bytes: mints sync filler normally.
        let openedConfirmed = try #require(
            await fixture.background(mint: mint).open(state: .registered)
        )
        #expect(openedConfirmed.filler != nil)
        #expect(mint.minted == 1)
        openedConfirmed.end()
    }

    @Test("#8054: background open rejects a previous account's cached vault before ownership is verified")
    func backgroundOpenRequiresVerifiedOwnershipAcrossAccountSwitch() async throws {
        let fixture = OpenerFixture()
        let keyA = String(repeating: "a", count: 32)
        let keyB = String(repeating: "b", count: 32)
        let itemsA = SeededKeychainItems(seed: ["master-key": keyA])
        let itemsB = SeededKeychainItems(seed: ["master-key": keyB])
        let vaultA = VaultSummary(id: "s8054-account-a-000001", name: "Account A")
        let vaultB = VaultSummary(id: "s8054-account-b-000002", name: "Account B")

        // Create two isolated empty databases on disk.
        let openedA = try await fixture.shared.open(vaultA.id, named: "Account A", mint: nil)
        fixture.shared.release(openedA.lease)
        let openedB = try await fixture.shared.open(vaultB.id, named: "Account B", mint: nil)
        fixture.shared.release(openedB.lease)
        let dirA = fixture.root
            .appendingPathComponent(VaultFiles.vaultsDirectoryName, isDirectory: true)
            .appendingPathComponent(vaultA.id, isDirectory: true)
        #expect(FileManager.default.fileExists(atPath: dirA.path))

        // Account A recorded its last vault with A's verifier.
        let verifierA = try #require(LaunchSnapshot.verifier(for: vaultA.id, store: testKeychain(itemsA)))
        fixture.snapshot.vaultOpened(vaultA, verifier: verifierA)

        // Account B signs in and confirms B's key, while B's registry has not arrived yet.
        let confirmB = AccountKeyConfirmationStore(
            defaults: try #require(UserDefaults(suiteName: "bg-8054-b-\(UUID().uuidString)"))
        )
        confirmB.markConfirmed(
            keyVerifier: try accountKeyVerifier(masterKey: Data(keyB.utf8)), accountEmail: "b@example.com"
        )
        let callsBefore = fixture.counting.calls
        let mint = TallyMint()

        let wrongAccount = await fixture.background(
            mint: mint, items: itemsB, keyConfirmation: confirmB
        ).open(state: .registered)

        #expect(wrongAccount == nil)
        #expect(fixture.counting.calls == callsBefore)
        #expect(mint.minted == 0)
        #expect(!fixture.shared.holds(vaultA.id))
        // Unverified cache and on-disk database must not be deleted.
        #expect(fixture.snapshot.lastVault == vaultA.id)
        #expect(FileManager.default.fileExists(atPath: dirA.path))

        // A bare last-vault ID alone (no verifier, no authenticated sealed name) cannot establish ownership,
        // even under Account A's own key. Clear first so the prior verifier is actually dropped.
        let confirmA = AccountKeyConfirmationStore(
            defaults: try #require(UserDefaults(suiteName: "bg-8054-a-\(UUID().uuidString)"))
        )
        confirmA.markConfirmed(
            keyVerifier: try accountKeyVerifier(masterKey: Data(keyA.utf8)), accountEmail: "a@example.com"
        )
        fixture.snapshot.vaultClosed()
        fixture.snapshot.vaultOpened(vaultA)
        let bareIdB = await fixture.background(
            mint: mint, items: itemsB, keyConfirmation: confirmB
        ).open(state: .registered)
        #expect(bareIdB == nil)
        let bareIdA = await fixture.background(
            mint: mint, items: itemsA, keyConfirmation: confirmA
        ).open(state: .registered)
        #expect(bareIdA == nil)
        #expect(fixture.counting.calls == callsBefore)
        #expect(mint.minted == 0)
        #expect(fixture.snapshot.lastVault == vaultA.id)

        // Same-account background open still works once ownership is verified.
        fixture.snapshot.vaultOpened(vaultA, verifier: verifierA)
        let sameAccount = try #require(
            await fixture.background(mint: mint, items: itemsA, keyConfirmation: confirmA).open(state: .registered)
        )
        #expect(sameAccount.filler != nil)
        #expect(mint.minted == 1)
        #expect(fixture.shared.holds(vaultA.id))
        sameAccount.end()

        // Account B opens its own verified vault cleanly.
        let verifierB = try #require(LaunchSnapshot.verifier(for: vaultB.id, store: testKeychain(itemsB)))
        fixture.snapshot.vaultOpened(vaultB, verifier: verifierB)
        let ownAccountB = try #require(
            await fixture.background(mint: mint, items: itemsB, keyConfirmation: confirmB).open(state: .registered)
        )
        #expect(ownAccountB.filler != nil)
        #expect(mint.minted == 2)
        #expect(fixture.shared.holds(vaultB.id))
        #expect(!fixture.shared.holds(vaultA.id))
        ownAccountB.end()
    }

    @Test("Switch vault releases the vault it leaves")
    func chooseAgainReleases() async throws {
        let fixture = OpenerFixture()
        let other = VaultSummary(id: "s4934-fedcba9876543210", name: "Home")
        fixture.snapshot.vaultOpened(fixture.summary)
        let model = VaultSelectionViewModel(
            registry: ListedVaults(rows: [fixture.summary, other]),
            opener: fixture.shared,
            snapshot: fixture.snapshot
        )
        await model.load()
        #expect(model.phase == .opened(fixture.summary))
        #expect(fixture.shared.holds(fixture.id))

        await model.open(other, source: "switch")
        #expect(!fixture.shared.holds(fixture.id))
        #expect(fixture.shared.holds(other.id))

        await model.chooseAgain()
        #expect(model.phase == .choosing([fixture.summary, other]))
        #expect(!fixture.shared.holds(other.id))
    }

    @Test("a vault whose filler could not be made is released")
    func aFailedOpenHoldsNothing() async {
        let fixture = OpenerFixture()
        let model = VaultSelectionViewModel(
            registry: ListedVaults(rows: [fixture.summary]),
            opener: fixture.shared,
            mint: RefusingMint(),
            snapshot: fixture.snapshot
        )

        await model.load()

        guard case .failedToOpen = model.phase else {
            Issue.record("the open did not fail: \(model.phase)")
            return
        }
        #expect(model.vault == nil)
        #expect(!fixture.shared.holds(fixture.id))
    }
}

private struct RefusingMint: VaultFillerMinting {
    func filler(for vault: Vault, named name: String) async throws -> any VaultFilling {
        throw SyncError.Locked
    }
}

/// Hands out one filler, so a test can count the passes run through it.
struct FixedMint: VaultFillerMinting {
    let made: PassFiller

    func filler(for vault: Vault, named name: String) async throws -> any VaultFilling { made }
}

/// Every request fails offline. Its own class, so this suite's logout never
/// shows up in another suite's request log.
final class UnreachableServer: URLProtocol, @unchecked Sendable {
    // swiftlint:disable static_over_final_class
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    // swiftlint:enable static_over_final_class

    override func startLoading() {
        client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
    }

    override func stopLoading() {}
}

@MainActor
@Suite("#4934 the composition root's vault handles", .serialized)
struct AuthStartupVaultTests {
    private let root = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
        .appendingPathComponent("s4934-root-\(UUID().uuidString)", isDirectory: true)
    private let vaultId = "s4934-0123456789abcdef"

    /// The production startup over a restored session, a stubbed network and a
    /// temp vault root, so the wipe below never reaches the host app's vaults.
    private func startup(
        _ items: SeededKeychainItems = SeededKeychainItems(seed: ["refresh-token": "r"])
    ) -> AuthStartup {
        let configuration = URLSessionTransport.defaultConfiguration()
        configuration.protocolClasses = [UnreachableServer.self]
        return AuthStartup(
            emitter: CoreEvents().emitter,
            transportConfiguration: configuration,
            keychainItems: items,
            vaultFiles: VaultFiles(emitter: CoreEventEmitter { _ in }, root: root)
        )
    }

    @Test("every vault model opens through the startup's one shared opener")
    func everyModelSharesTheOpener() async throws {
        let startup = startup()
        await startup.begin()

        #expect(try #require(startup.vaultModel(for: .registered)).opener === startup.vaultHandles)
        #expect(startup.localVaultModel().opener === startup.vaultHandles)
    }

    @Test("a second begin waits for the first instead of building a second session")
    func beginRunsOnce() async {
        let alone = SeededKeychainItems(seed: ["refresh-token": "r"])
        await startup(alone).begin()

        let raced = SeededKeychainItems(seed: ["refresh-token": "r"])
        let startup = startup(raced)
        async let first: Void = startup.begin()
        async let second: Void = startup.begin()
        _ = await (first, second)

        #expect(raced.readAccounts.count == alone.readAccounts.count)
    }

    @Test("sign-out and revocation release every vault and remove its directory", arguments: [false, true])
    func theWipeReleasesTheVaults(revoked: Bool) async throws {
        let startup = startup()
        await startup.begin()
        _ = try await startup.vaultHandles.open(vaultId, named: "", mint: nil)
        let directory = root
            .appendingPathComponent(VaultFiles.vaultsDirectoryName, isDirectory: true)
            .appendingPathComponent(vaultId, isDirectory: true)
        #expect(FileManager.default.fileExists(atPath: directory.path))
        let account = try #require(startup.account)

        if revoked {
            #expect(await account.revocationDetected())
        } else {
            await account.signOut()
        }

        #expect(!startup.vaultHandles.holds(vaultId))
        #expect(!FileManager.default.fileExists(atPath: directory.path))
    }
}
