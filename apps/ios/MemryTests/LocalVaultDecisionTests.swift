import Foundation
import MemryCore
import Testing

@testable import Memry

// A paid plan with every vault slot used, signed in on a device that holds a
// local vault with content. The account's vault opens and syncs, the user is
// asked once about the local one, and a merge moves the local database to the
// account vault's id with its notes and outbox intact.

private func isolatedLocal() -> LocalVaultStore {
    LocalVaultStore(defaults: UserDefaults(suiteName: "local-decision-\(UUID().uuidString)")!)
}

/// A local vault the account refused for its vault limit.
private func waitingLocal() -> (LocalVaultStore, VaultSummary) {
    let store = isolatedLocal()
    store.create()
    store.markRefusedByLimit()
    return (store, store.summary!)
}

private let account = VaultSummary(id: "account-vault", name: "Work")

private func billing(plan: String, status: String) -> BillingStatus {
    BillingStatus(
        email: "a@b.c", plan: plan, status: status, cadence: "annual",
        storageLimit: 0, storageUsed: 0, maxFileSize: 0, maxVaults: 1, versionHistoryDays: 30,
        expiresAt: nil, store: "paddle", manageUrl: nil, willRenew: nil, appAccountToken: nil,
        canManageBilling: nil
    )
}

private struct Rows: VaultRegistry {
    let rows: [VaultSummary]
    func vaults() async throws -> [VaultSummary] { rows }
}

@MainActor
@Suite("Local vault decision")
struct LocalVaultDecisionTests {
    // MARK: - Which vault opens

    @Test("a waiting local vault never reopens over the account's vault, even when it was last open")
    func accountVaultOpensFirst() {
        let (local, row) = waitingLocal()
        #expect(VaultAutoOpen.pick([account, row], last: row.id, local: local) == account)
        #expect(VaultAutoOpen.pick([account, row], last: nil, local: local) == account)
    }

    @Test("a kept local vault reopens when it was last open, and asks nothing")
    func keptLocalReopens() {
        let (local, row) = waitingLocal()
        local.setKeptLocal(true)
        #expect(VaultAutoOpen.pick([account, row], last: row.id, local: local) == row)
        #expect(LocalVaultPrompt.of(opened: account, local: local) == nil)
    }

    @Test("a local vault refused for having no plan keeps the old rule: the last vault reopens")
    func noPlanKeepsLastVault() {
        let local = isolatedLocal()
        local.create()
        let row = local.summary!
        #expect(VaultAutoOpen.pick([account, row], last: row.id, local: local) == row)
        #expect(VaultAutoOpen.pick([account, row], last: nil, local: local) == nil)
        #expect(LocalVaultPrompt.of(opened: account, local: local) == nil)
    }

    @Test("the prompt asks about the local vault over the account vault that opened")
    func promptOverAccountVault() {
        let (local, row) = waitingLocal()
        #expect(LocalVaultPrompt.of(opened: account, local: local) == LocalVaultPrompt(local: row, target: account, failure: nil))
        #expect(LocalVaultPrompt.of(opened: row, local: local) == nil)
    }

    @Test("an attached vault is no longer waiting")
    func attachClearsRefusal() {
        let (local, row) = waitingLocal()
        local.markAttached()
        #expect(!local.isRefusedByLimit)
        #expect(LocalVaultPrompt.of(opened: account, local: local) == nil)
        #expect(VaultAutoOpen.pick([account, row], last: row.id, local: local) == row)
    }

    @Test("only the vault-limit 402 marks the local vault as refused for its limit")
    func limitRefusalIsRecorded() async {
        for (code, refused) in [("SYNC_VAULT_LIMIT_EXCEEDED", true), ("SYNC_PAYMENT_REQUIRED", false)] {
            let local = isolatedLocal()
            local.create()
            let session = FakeAuthSession(from: .registered)
            session.failRegisterVault(with: AuthError.Api(source: .PaymentRequired(code: code, message: "")))
            let attach = LocalVaultAttach(session: session, store: local, isEmpty: { _ in false })
            #expect(await attach.run(accountVaults: [account]) == .needsPlan)
            #expect(local.isRefusedByLimit == refused)
        }
    }

    @Test("signed in on a full plan, the account's vault opens with the prompt, not the local vault")
    func loadOpensAccountWithPrompt() async {
        let (local, row) = waitingLocal()
        let snapshot = isolatedSnapshot()
        snapshot.vaultOpened(row)
        let opener = ScriptedOpener()
        let model = VaultSelectionViewModel(
            registry: Rows(rows: [account, row]),
            opener: SharedVaultOpener(inner: opener),
            snapshot: snapshot,
            local: local
        )

        await model.load()

        #expect(model.phase == .opened(account))
        #expect(opener.openedVaultIds == [account.id])
        #expect(model.localPrompt?.local == row)
        model.keepLocalVault()
        #expect(model.localPrompt == nil)
        #expect(local.isKeptLocal)
    }

    // MARK: - The account card

    @Test("a paid user's unsynced local vault reads as the vault limit, never as needing a plan")
    func cardSaysVaultLimit() {
        let plus = billing(plan: "plus", status: "active")
        #expect(AccountCardState.of(hasSession: true, billing: plus, vaultIsUnattached: true) == .vaultLimit(plus))
        let free = billing(plan: "free", status: "inactive")
        #expect(AccountCardState.of(hasSession: true, billing: free, vaultIsUnattached: true) == .needsPlan(email: "a@b.c"))
        let lapsed = billing(plan: "plus", status: "canceled")
        #expect(AccountCardState.of(hasSession: true, billing: lapsed, vaultIsUnattached: true) == .needsPlan(email: "a@b.c"))
    }

    // MARK: - The merge, through the real core

    private static func session() throws -> AuthSession {
        let configuration = URLSessionTransport.defaultConfiguration()
        configuration.protocolClasses = [NoRequestURLProtocol.self]
        return try AuthComposition.makeSession(
            environment: .staging,
            device: AuthComposition.device(appVersion: "0.1.0+local-merge"),
            emitter: CoreEvents().emitter,
            transportConfiguration: configuration,
            keychainItems: RecordingKeychainItems()
        )
    }

    @MainActor
    private struct World {
        let root: URL
        let files: VaultFiles
        let session: AuthSession
        let merge: LocalVaultMerge

        init() throws {
            root = FileManager.default.temporaryDirectory.appendingPathComponent("local-merge-\(UUID().uuidString)")
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            files = VaultFiles(emitter: CoreEventEmitter { _ in }, root: root)
            session = try LocalVaultDecisionTests.session()
            let content = LocalVaultContent(files: files, session: session, executor: CoreExecutor(label: "local-merge"))
            merge = LocalVaultMerge(files: files, store: isolatedLocal()) { try await !content.isEmpty($0) }
        }

        /// Opens the vault in its folder, writes the titled notes, and closes it.
        func write(_ id: String, notes titles: [String]) throws {
            let directory = try files.vaultDirectory(id)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let vault = try Vault.open(vaultId: id, directory: directory.path)
            let writer = try vault.notesWriter(store: TaskTestKeychain())
            for title in titles { _ = try writer.create(title: title, folderPath: nil) }
        }

        func open(_ id: String) throws -> Vault {
            try Vault.open(vaultId: id, directory: files.vaultDirectory(id).path)
        }
    }

    @Test("a waiting phone vault cannot replace a retained copy, even with a pre-reset prompt")
    func offlineCopySurvivesMerge() async throws {
        let world = try World()
        defer { try? FileManager.default.removeItem(at: world.root) }
        let (local, row) = waitingLocal()
        try world.write(row.id, notes: ["Phone"])
        try world.write(account.id, notes: ["Only remaining copy"])
        let session = FakeAuthSession(from: .registered)
        let model = VaultSelectionViewModel(
            registry: Rows(rows: [account, row]),
            opener: SharedVaultOpener(inner: ScriptedOpener()),
            session: session,
            snapshot: isolatedSnapshot(),
            local: local,
            localMerge: LocalVaultMerge(files: world.files, store: local) { _ in false }
        )
        await model.load()
        let prompt = try #require(model.localPrompt)
        session.scriptVaults(.failure(.Transport(source: .Offline)))
        await model.mergeLocalVault(prompt)
        #expect(try world.open(account.id).notes().list().map(\.title) == ["Only remaining copy"])
        #expect(try world.open(row.id).notes().list().map(\.title) == ["Phone"])
        #expect(model.localPrompt?.failure != nil)

        session.scriptVaults(.success([]))
        await model.mergeLocalVault(prompt)
        #expect(try world.open(account.id).notes().list().map(\.title) == ["Only remaining copy"])
        #expect(try world.open(row.id).notes().list().map(\.title) == ["Phone"])

        session.scriptVaults(.success([account]), reset: .scheduled(requestId: "pending", deleteAt: 1234))
        await model.mergeLocalVault(prompt)
        #expect(try world.open(account.id).notes().list().map(\.title) == ["Only remaining copy"])
        #expect(try world.open(row.id).notes().list().map(\.title) == ["Phone"])

        session.scriptVaults(.success([account]))
        local.rememberOfflineCopies([account.id])
        await model.mergeLocalVault(prompt)

        #expect(try world.open(account.id).notes().list().map(\.title) == ["Only remaining copy"])
        #expect(try world.open(row.id).notes().list().map(\.title) == ["Phone"])
        #expect(local.id == row.id)
        #expect(model.localPrompt == nil)
    }

    @Test("a merge moves the local notes and their outbox to the account vault's id")
    func mergeKeepsNotesAndOutbox() async throws {
        let world = try World()
        defer { try? FileManager.default.removeItem(at: world.root) }
        let (local, row) = waitingLocal()
        try world.write(row.id, notes: ["Written on the iPad"])
        try world.write(account.id, notes: [])
        let session = FakeAuthSession(from: .registered)
        let model = VaultSelectionViewModel(
            registry: Rows(rows: [account]),
            opener: SharedVaultOpener(inner: ScriptedOpener()),
            session: session,
            snapshot: isolatedSnapshot(),
            local: local,
            localMerge: world.merge
        )
        await model.load()
        session.scriptVaults(.failure(.Transport(source: .Offline)))
        await model.mergeLocalVault(try #require(model.localPrompt))
        #expect(local.id == row.id)
        session.scriptVaults(.success([account]))
        await model.mergeLocalVault(try #require(model.localPrompt))
        #expect(local.id == nil)

        let merged = try world.open(account.id)
        #expect(merged.id() == account.id)
        #expect(try merged.notes().list().map(\.title) == ["Written on the iPad"])
        #expect(try merged.sync(session: world.session).pendingChanges() > 0)
        #expect(!FileManager.default.fileExists(atPath: try world.files.vaultDirectory(row.id).path))
    }

    @Test("a merge refuses to replace an account vault copy that has not pushed its changes")
    func mergeKeepsUnpushedAccountChanges() async throws {
        let world = try World()
        defer { try? FileManager.default.removeItem(at: world.root) }
        try world.write("local-vault", notes: ["Written on the iPad"])
        try world.write(account.id, notes: ["Not pushed yet"])

        await #expect(throws: LocalVaultMergeBlocked(targetName: "Work")) {
            try await world.merge.run(local: "local-vault", into: account)
        }

        #expect(try world.open(account.id).notes().list().map(\.title) == ["Not pushed yet"])
        #expect(try world.open("local-vault").notes().list().map(\.title) == ["Written on the iPad"])
    }

    @Test("a merge with no account vault copy on this device moves the local folder")
    func mergeWithoutAccountCopy() async throws {
        let world = try World()
        defer { try? FileManager.default.removeItem(at: world.root) }
        try world.write("local-vault", notes: ["Written on the iPad"])

        try await world.merge.run(local: "local-vault", into: account)

        #expect(try world.open(account.id).notes().list().map(\.title) == ["Written on the iPad"])
    }
}
