import Foundation
import MemryCore
import Testing

@testable import Memry

// The Templates list over a scratch vault and the real core: a create the
// core refuses (a taken name, a name over 200 UTF-16 units) is shown, not
// dropped, and nothing is written. A refused write stays shown until the
// next successful write or load.

@MainActor
@Suite("Templates list")
struct TemplatesListTests {
    @Test func a_refused_create_is_shown_and_writes_nothing() async throws {
        let scratch = try TasksTestVault()
        let model = try TemplatesListModel(context: context(scratch))

        let mine = await model.create(name: "Mine")
        #expect(mine != nil)
        #expect(model.failure == nil)

        for refused in ["  mine ", String(repeating: "x", count: 201)] {
            model.failure = nil
            #expect(await model.create(name: refused) == nil)
            #expect(model.failure?.code == ErrorCode("storage.invalid"))
        }
        await model.load()
        #expect(model.templates.filter { !$0.isBuiltIn }.map(\.name) == ["Mine"])
    }

    @Test func a_refused_duplicate_stays_shown_until_the_next_success() async throws {
        let scratch = try TasksTestVault()
        let model = try TemplatesListModel(context: context(scratch))
        _ = await model.create(name: "Mine")
        let mine = try #require(model.templates.first { $0.name == "Mine" })

        await model.duplicate(mine, name: "")
        #expect(model.failure?.code == ErrorCode("storage.invalid"))
        await model.duplicate(mine, name: "Mine")
        #expect(model.failure == nil)
        #expect(model.templates.filter { !$0.isBuiltIn }.map(\.name) == ["Mine", "Mine 2"])
    }

    private func context(_ scratch: TasksTestVault) throws -> SettingsContext {
        SettingsContext(
            store: SettingsStore(core: try scratch.vault.settings(store: TaskTestKeychain())),
            tasks: scratch.store,
            content: scratch.tasks,
            notes: scratch.vault.notes(),
            account: AccountModel(session: FakeAuthSession(from: .signedOut), filler: nil),
            vaults: VaultSelectionViewModel(
                registry: NoVaults(),
                opener: SharedVaultOpener(inner: ScriptedOpener()),
                snapshot: isolatedSnapshot()
            ),
            vaultId: "vault-test",
            vault: scratch.vault
        )
    }
}

private struct NoVaults: VaultRegistry {
    func vaults() async throws -> [VaultSummary] { [] }
}
