import Foundation
import MemryCore
import Synchronization
import Testing
import UIKit

@testable import Memry

// T155. The picker, and the one rule that has teeth here: **an empty vault list
// and a list that could not be read are different screens.** The reader behind
// `GET /sync/vaults` once used a `filter_map` and told an account holding four
// vaults that it had none. This file asserts the two facts separately, in both
// directions, so an implementation that collapsed one into the other fails
// twice rather than passing quietly.

/// A scripted registry. It answers exactly what a test wrote down, and an
/// unscripted call is a loud failure rather than an empty list.
private struct ScriptedRegistry: VaultRegistry {
    let answer: Result<[VaultSummary], any Error>

    func vaults() async throws -> [VaultSummary] { try answer.get() }
}

private struct RegistryUnreachable: Error {}

/// A working opener: it succeeds, records the id, and hands back a `Vault` that
/// is not connected to anything.
///
/// `Vault(noHandle:)` is the generated escape hatch for exactly this — a value
/// of the right type with no Rust object behind it. Nothing here calls a method
/// on it, and nothing may: the handle is zero and the FFI would crash. The
/// **real** opener, with the real `VaultFiles` and the real core, is driven in
/// `VaultOpeningTests`, which is where the security obligation lives.
final class ScriptedOpener: VaultOpening, @unchecked Sendable {
    private let failure: (any Error)?
    /// The ids that fail, or nil for every id.
    private let failingIds: Set<String>?
    private let opened = Mutex<[String]>([])

    init(failing: (any Error)? = nil, only failingIds: Set<String>? = nil) {
        failure = failing
        self.failingIds = failingIds
    }

    var openedVaultIds: [String] { opened.withLock { $0 } }

    func open(_ vaultId: String) async throws -> Vault {
        opened.withLock { $0.append(vaultId) }
        if let failure, failingIds?.contains(vaultId) ?? true { throw failure }
        return Vault(noHandle: Vault.NoHandle())
    }
}

/// A launch snapshot of its own. `LaunchSnapshot.shared` is one value for the
/// whole process, and these tests run in parallel with each other and with
/// every other suite that opens a vault: a vault one of them remembered made
/// another's `load()` reopen it instead of offering the choice (#2834).
func isolatedSnapshot() -> LaunchSnapshot {
    LaunchSnapshot(defaults: UserDefaults(suiteName: "vault-selection-\(UUID().uuidString)")!)
}

func summary(_ id: String, _ name: String?) -> VaultSummary {
    VaultSummary(id: id, name: name)
}

@MainActor
@Suite("T155 vault selection")
struct VaultSelectionTests {
    @Test("after reset the new vault opens first and only downloaded account copies stay available offline")
    func resetKeepsVerifiedDownloads() async throws {
        let localDefaults = UserDefaults(suiteName: UUID().uuidString)!
        let local = LocalVaultStore(defaults: localDefaults)
        let copies = ResetVaultCopies(local: local) { ["old", "unverified"].contains($0) }
        let fresh = summary("fresh", "New")
        let session = FakeAuthSession(from: .registered, directory: MobileVaultDirectory(
            vaults: [fresh], localOnlyIds: ["old", "missing"], history: "membership", afterReset: true
        ))
        let defaults = UserDefaults(suiteName: UUID().uuidString)!
        let snapshot = LaunchSnapshot(defaults: defaults)
        let keys = TaskTestKeychain()
        try keys.set(key: .masterKey, value: Data(repeating: 7, count: 32))
        snapshot.vaultOpened(summary("old", nil))
        let selection = VaultSelectionViewModel(
            registry: CoreVaultRegistry(session: session, copies: copies),
            opener: SharedVaultOpener(inner: ScriptedOpener()),
            secureStore: keys,
            session: session,
            snapshot: snapshot,
            syncable: { !local.isOfflineCopy($0) },
            local: local
        )
        selection.preferredVaultID = fresh.id
        await selection.load()
        #expect(selection.phase == .opened(fresh))
        let rows = try await selection.accountVaults()
        #expect(rows.map(\.id) == ["fresh", "old"])
        let old = try #require(rows.last)
        await selection.open(old)
        #expect(selection.phase == .opened(old))
        #expect(local.isOfflineCopy(old.id))
        #expect(!local.isOfflineCopy(fresh.id))

        let restarted = LocalVaultStore(defaults: localDefaults)
        let opener = ScriptedOpener()
        let offline = VaultSelectionViewModel(
            registry: ScriptedRegistry(answer: .failure(ApiError.Transport(source: .Offline))),
            opener: SharedVaultOpener(inner: opener),
            secureStore: keys,
            session: session,
            snapshot: LaunchSnapshot(defaults: defaults),
            syncable: { !restarted.isOfflineCopy($0) },
            local: restarted
        )
        await offline.load()
        #expect(opener.openedVaultIds == [old.id])
        #expect(restarted.isOfflineCopy(old.id))
        try keys.set(key: .masterKey, value: Data(repeating: 8, count: 32))
        #expect(LaunchSnapshot(defaults: defaults).accountVault(store: keys) == nil)
    }

    private func model(
        _ answer: Result<[VaultSummary], any Error>,
        opener: ScriptedOpener = ScriptedOpener(),
        snapshot: LaunchSnapshot = isolatedSnapshot()
    ) -> VaultSelectionViewModel {
        VaultSelectionViewModel(
            registry: ScriptedRegistry(answer: answer),
            opener: SharedVaultOpener(inner: opener),
            snapshot: snapshot
        )
    }

    @Test("an account with no vaults is empty, and is never reported as a failure")
    func anEmptyAccountIsEmpty() async {
        let opener = ScriptedOpener()
        let selection = model(.success([]), opener: opener)
        await selection.load()
        #expect(selection.phase == .empty)
        #expect(selection.vault == nil)
        #expect(selection.isSwitchable == false)
        // Nothing was opened, because there was nothing to open.
        #expect(opener.openedVaultIds.isEmpty)
    }

    @Test("a registry that could not be read is a failure, and is never reported as empty")
    func anUnreadableRegistryIsNotEmpty() async {
        let selection = model(.failure(RegistryUnreachable()))
        await selection.load()
        guard case let .unreadable(error) = selection.phase else {
            Issue.record("an unreadable registry rendered as \(selection.phase)")
            return
        }
        // `DESIGN.md`: an unrecognised error is loud, never blank.
        #expect(!error.title.isEmpty)
        #expect(error.isUserVisible)
        #expect(selection.phase != .empty)
    }

    @Test("a core refusal keeps its own sentence rather than becoming a generic one")
    func aCoreRefusalKeepsItsMapping() async {
        let selection = model(.failure(ApiError.Unauthorized(code: "AUTH_EXPIRED", message: "expired")))
        await selection.load()
        guard case let .unreadable(error) = selection.phase else {
            Issue.record("a refused registry read rendered as \(selection.phase)")
            return
        }
        #expect(error.code != ErrorMapping.unrecognised.code)
    }

    /// data-model §C.2 draws `VaultChoice` as "account holds **more than one**
    /// vault and none is chosen". One vault is not a choice.
    @Test("one vault is opened without asking")
    func oneVaultIsOpenedWithoutAsking() async {
        let opener = ScriptedOpener()
        let selection = model(.success([summary("only", "Personal")]), opener: opener)
        await selection.load()
        #expect(selection.phase == .opened(summary("only", "Personal")))
        #expect(selection.vault != nil)
        #expect(opener.openedVaultIds == ["only"])
        // There is nothing to switch to, so no switch is offered.
        #expect(selection.isSwitchable == false)
    }

    @Test("more than one vault is a choice, and nothing is opened until one is made")
    func moreThanOneVaultIsAChoice() async {
        let opener = ScriptedOpener()
        let vaults = [summary("a", "Work"), summary("b", "Personal")]
        let selection = model(.success(vaults), opener: opener)
        await selection.load()
        #expect(selection.phase == .choosing(vaults))
        #expect(selection.vault == nil)
        #expect(opener.openedVaultIds.isEmpty)
        #expect(selection.isSwitchable)

        await selection.open(vaults[1])
        #expect(opener.openedVaultIds == ["b"])
        #expect(selection.phase == .opened(vaults[1]))
        #expect(selection.vault != nil)
    }

    @Test("a vault that will not open says so, and leaves no handle behind")
    func aFailedOpenLeavesNoHandle() async {
        let refusal = StorageError.Migration(version: 21, what: "a migration refused")
        let opener = ScriptedOpener(failing: refusal)
        let selection = model(.success([summary("only", "Personal")]), opener: opener)
        await selection.load()
        guard case let .failedToOpen(which, error) = selection.phase else {
            Issue.record("a failed open rendered as \(selection.phase)")
            return
        }
        #expect(which.id == "only")
        #expect(error.code == ErrorMapping.userFacing(refusal).code)
        // A half-open vault must not be readable.
        #expect(selection.vault == nil)
    }

    /// Switching re-reads the registry and drops the previous handle, which is
    /// what closes that vault's database — and therefore what makes the next
    /// open a **second** open with new sidecars to sweep.
    @Test("switching vaults drops the open handle and asks again")
    func switchingDropsTheHandle() async {
        let opener = ScriptedOpener()
        let vaults = [summary("a", "Work"), summary("b", "Personal")]
        let selection = model(.success(vaults), opener: opener)
        await selection.load()
        await selection.open(vaults[0])
        #expect(selection.vault != nil)

        await selection.chooseAgain()
        #expect(selection.vault == nil)
        #expect(selection.phase == .choosing(vaults))
        #expect(opener.openedVaultIds == ["a"])
    }

    @Test("switching vaults removes the widget snapshot")
    func switchingClearsTheWidgetSnapshot() async throws {
        let group = try TemporaryGroup()
        let vaults = [summary("a", "Work"), summary("b", "Personal")]
        let selection = model(.success(vaults))
        selection.widgetSnapshots = group.store
        await selection.load()
        await selection.open(vaults[0])
        try group.store.write(sampleMeta(vaultId: "a"))

        await selection.chooseAgain()

        #expect(!FileManager.default.fileExists(atPath: group.folder.path))
    }

    /// Settings › Vaults switches from the opened vault with no trip through
    /// the list. The old vault's snapshot goes before the new one opens, so a
    /// failed open leaves nothing and a run started under it cannot land.
    @Test("switching vaults from Settings removes the widget snapshot, also when the open fails",
          arguments: [false, true])
    func aSettingsSwitchClearsTheWidgetSnapshot(failing: Bool) async throws {
        let group = try TemporaryGroup()
        let vaults = [summary("a", "Work"), summary("b", "Personal")]
        let opener = ScriptedOpener(failing: failing ? RegistryUnreachable() : nil, only: ["b"])
        let selection = model(.success(vaults), opener: opener)
        selection.widgetSnapshots = group.store
        await selection.load()
        await selection.open(vaults[0])
        try group.store.write(sampleMeta(vaultId: "a"))
        let started = group.store.generation

        await selection.open(vaults[1], source: "switch")

        #expect(opener.openedVaultIds == ["a", "b"])
        #expect(!FileManager.default.fileExists(atPath: group.folder.path))
        #expect(group.store.generation != started, "a run started under the old vault could still land")
    }

    @Test("reopening the open vault keeps its widget snapshot")
    func reopeningKeepsTheWidgetSnapshot() async throws {
        let group = try TemporaryGroup()
        let vaults = [summary("a", "Work"), summary("b", "Personal")]
        let selection = model(.success(vaults))
        selection.widgetSnapshots = group.store
        await selection.load()
        await selection.open(vaults[0])
        try group.store.write(sampleMeta(vaultId: "a"))

        await selection.open(vaults[0], source: "switch")

        #expect(group.store.read(WidgetMeta.self).value == sampleMeta(vaultId: "a"))
    }

    @Test("a retry after an unreadable registry keeps the widget snapshot")
    func aRetryKeepsTheWidgetSnapshot() async throws {
        let group = try TemporaryGroup()
        let selection = model(.failure(RegistryUnreachable()))
        selection.widgetSnapshots = group.store
        await selection.load()
        try group.store.write(sampleMeta())

        await selection.chooseAgain()

        #expect(group.store.read(WidgetMeta.self).value == sampleMeta())
    }

    @Test("the vault open last time reopens without asking, and switching forgets it")
    func theLastVaultReopensUntilSwitched() async {
        let snapshot = isolatedSnapshot()
        snapshot.vaultOpened(VaultSummary(id: "b", name: nil))
        let opener = ScriptedOpener()
        let vaults = [summary("a", "Work"), summary("b", "Personal")]
        let selection = model(.success(vaults), opener: opener, snapshot: snapshot)
        await selection.load()
        #expect(selection.phase == .opened(vaults[1]))
        #expect(opener.openedVaultIds == ["b"])

        await selection.chooseAgain()
        #expect(snapshot.lastVault == nil)
        #expect(selection.phase == .choosing(vaults))
        #expect(opener.openedVaultIds == ["b"])
    }
}

@Suite("T155 vault names")
struct VaultLabelTests {
    @Test("a named vault is rendered by its name")
    func aNamedVaultKeepsItsName() {
        let label = VaultLabel(summary("a", "Work"))
        #expect(label == .named("Work"))
        #expect(label.text == "Work")
        #expect(label.isPlaceholder == false)
    }

    /// `VaultSummary.name` is `Optional` on purpose: absent means the registry
    /// row carries no name, which is a different fact from a row whose name is
    /// empty. Coalescing either to `""` renders a blank row and loses both.
    @Test("a vault with no name and a vault with an empty name are told apart")
    func absentIsNotEmpty() {
        let absent = VaultLabel(summary("a", nil))
        let blank = VaultLabel(summary("b", ""))
        #expect(absent == .unnamed)
        #expect(blank == .blankName)
        #expect(absent != blank)
        #expect(absent.text != blank.text)
        // Neither renders as nothing.
        #expect(!absent.text.isEmpty)
        #expect(!blank.text.isEmpty)
        #expect(absent.isPlaceholder)
        #expect(blank.isPlaceholder)
    }

    /// A vault id identifies content. It is never logged (`Log` has nowhere to
    /// put one) and it is not shown either.
    @Test("the vault id is never the label")
    func theIdIsNotTheLabel() {
        for label in [VaultLabel(summary("vault-0123", nil)), VaultLabel(summary("vault-0123", ""))] {
            #expect(!label.text.contains("vault-0123"))
        }
    }
}
