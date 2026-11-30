import Foundation
import MemryCore
import Synchronization
import Testing

@testable import Memry

// #4934, REVIEW-6108. Each holder of a `SharedVaultOpener` entry — the shell
// and a background pass — holds it until it lets go, and one holder letting go
// never closes the vault under another. Every open is the production
// `CoreVaultOpener` chain `OpenerFixture` builds.

private struct Rows: VaultRegistry {
    let rows: [VaultSummary]
    func vaults() async throws -> [VaultSummary] { rows }
}

@MainActor
@Suite("#4934 vault leases", .serialized)
struct VaultLeaseTests {
    /// A second vault, so Switch vault shows the list instead of reopening.
    private let other = VaultSummary(id: "s4934-fedcba9876543210", name: "Home")

    private func shell(_ fixture: OpenerFixture, mint: TallyMint, rows: [VaultSummary]) -> VaultSelectionViewModel {
        VaultSelectionViewModel(
            registry: Rows(rows: rows),
            opener: fixture.shared,
            mint: mint,
            snapshot: fixture.snapshot
        )
    }

    @Test("Switch vault and a re-pick while a background pass holds the vault keep one handle")
    func switchAndRepickWhileBackgroundHoldsKeepsOneHandle() async throws {
        let fixture = OpenerFixture()
        fixture.snapshot.vaultOpened(fixture.summary)
        let mint = TallyMint()
        let model = shell(fixture, mint: mint, rows: [fixture.summary, other])
        let background = try #require(await fixture.background(mint: mint).open(state: .registered))
        await model.load()
        #expect(model.vault === background.vault)

        await model.chooseAgain()
        await model.open(fixture.summary)

        #expect(model.vault === background.vault)
        #expect(model.filler as AnyObject === background.filler as AnyObject)
        #expect(fixture.counting.calls == 1)
        #expect(mint.minted == 1)
    }

    @Test("Switch vault leaves the vault a background pass holds open, and its end closes it")
    func switchWhileBackgroundHoldsKeepsItOpen() async throws {
        let fixture = OpenerFixture()
        fixture.snapshot.vaultOpened(fixture.summary)
        let mint = TallyMint()
        let model = shell(fixture, mint: mint, rows: [fixture.summary, other])
        let background = try #require(await fixture.background(mint: mint).open(state: .registered))
        await model.load()

        await model.open(other, source: "switch")
        #expect(fixture.shared.holds(fixture.id))
        let again = try await fixture.shared.open(fixture.id, named: "", mint: mint)
        #expect(again.vault === background.vault)
        fixture.shared.release(again.lease)

        background.end()
        #expect(!fixture.shared.holds(fixture.id))
        #expect(fixture.shared.holds(other.id))
    }

    @Test("a background pass ending leaves the shell's vault open")
    func backgroundEndLeavesTheShellsVault() async throws {
        let fixture = OpenerFixture()
        fixture.snapshot.vaultOpened(fixture.summary)
        let filler = PassFiller()
        let mint = TallyMint()
        let model = shell(fixture, mint: mint, rows: [fixture.summary, other])
        await model.load()
        let background = fixture.background(mint: FixedMint(made: filler))

        await CalendarBackgroundRefresh().run(FakeTaskRun()) { await background.open(state: .registered) }.value

        #expect(fixture.shared.holds(fixture.id))
        let again = try await fixture.shared.open(fixture.id, named: "", mint: mint)
        #expect(again.vault === model.vault)
        #expect(again.filler as AnyObject === model.filler as AnyObject)
        #expect(fixture.counting.calls == 1)
        #expect(mint.minted == 1)
        // The pass ran over the shell's filler, not the background mint's.
        #expect(filler.passes == 0)
        fixture.shared.release(again.lease)

        await model.chooseAgain()
        #expect(!fixture.shared.holds(fixture.id))
    }

    @Test("a finished headless pass lets the vault go")
    func aFinishedHeadlessPassLetsGo() async {
        let fixture = OpenerFixture()
        fixture.snapshot.vaultOpened(fixture.summary)
        let filler = PassFiller()
        let background = fixture.background(mint: FixedMint(made: filler))
        let task = FakeTaskRun()

        await CalendarBackgroundRefresh().run(task) { await background.open(state: .registered) }.value

        #expect(filler.passes >= 1)
        #expect(task.completions == [true])
        #expect(!fixture.shared.holds(fixture.id))
    }

    @Test("sign-out while the shell and a background pass both hold the vault drops it for both")
    func releaseAllWhileBothHold() async throws {
        let fixture = OpenerFixture()
        fixture.snapshot.vaultOpened(fixture.summary)
        let mint = TallyMint()
        let model = shell(fixture, mint: mint, rows: [fixture.summary, other])
        let background = try #require(await fixture.background(mint: mint).open(state: .registered))
        await model.load()
        #expect(fixture.counting.calls == 1)

        fixture.shared.releaseAll()
        #expect(!fixture.shared.holds(fixture.id))

        // The next open is a new entry, and the old holders letting go late
        // never closes it.
        let reopened = try await fixture.shared.open(fixture.id, named: "", mint: mint)
        #expect(reopened.vault !== background.vault)
        #expect(fixture.counting.calls == 2)
        background.end()
        await model.chooseAgain()
        #expect(fixture.shared.holds(fixture.id))
        fixture.shared.release(reopened.lease)
        #expect(!fixture.shared.holds(fixture.id))
    }

    /// The vault whose pictures `NoteAttachmentViews` reads now.
    private var picturesVault: String? {
        AttachmentPaths.imagesDirectory?.deletingLastPathComponent().lastPathComponent
    }

    @Test("re-picking a vault a background pass holds points the pictures back at it")
    func aJoinedOpenPointsThePicturesAtItsVault() async throws {
        let fixture = OpenerFixture()
        fixture.snapshot.vaultOpened(fixture.summary)
        let model = shell(fixture, mint: TallyMint(), rows: [fixture.summary, other])
        let background = try #require(await fixture.background(mint: nil).open(state: .registered))
        await model.load()

        await model.open(other, source: "switch")
        #expect(picturesVault == other.id)
        await model.open(fixture.summary, source: "switch")

        #expect(model.vault === background.vault)
        #expect(picturesVault == fixture.id)
    }

    @Test("a vault model dropped without Switch vault gives its vault back")
    func aDroppedModelReleasesItsVault() async throws {
        let fixture = OpenerFixture()
        fixture.snapshot.vaultOpened(fixture.summary)
        var local: VaultSelectionViewModel? = shell(fixture, mint: TallyMint(), rows: [fixture.summary, other])
        await local?.load()
        #expect(fixture.shared.holds(fixture.id))

        // Sign-in replaces the free path's model (`AuthRootView.route`).
        local = nil
        let account = shell(fixture, mint: TallyMint(), rows: [fixture.summary, other])
        await account.load()
        await account.chooseAgain()
        #expect(!fixture.shared.holds(fixture.id))

        await account.open(other, source: "select")
        await account.open(fixture.summary, source: "select")
        #expect(picturesVault == fixture.id)
    }

    @Test("an expiry during the headless open starts no pass and lets the vault go")
    func expiryDuringTheHeadlessOpenStartsNoPass() async {
        let fixture = OpenerFixture()
        fixture.snapshot.vaultOpened(fixture.summary)
        let filler = PassFiller()
        let background = fixture.background(mint: FixedMint(made: filler))
        let gate = HeldPass()
        let task = FakeTaskRun()
        let work = CalendarBackgroundRefresh().run(task) {
            await gate.run()
            return await background.open(state: .registered)
        }
        while !gate.started { await Task.yield() }

        task.expirationHandler?()
        while task.completions.isEmpty { await Task.yield() }
        gate.finish()
        await work.value

        #expect(filler.passes == 0)
        #expect(task.completions == [false])
        #expect(!fixture.shared.holds(fixture.id))
    }

    @Test("a release during the background open hands out no vault and mints no filler")
    func aReleaseDuringTheBackgroundOpenYieldsNoVault() async {
        let fixture = OpenerFixture(held: true)
        fixture.snapshot.vaultOpened(fixture.summary)
        let mint = TallyMint()
        async let opened = fixture.background(mint: mint).open(state: .registered)
        while fixture.counting.calls == 0 { await Task.yield() }

        fixture.shared.releaseAll()
        fixture.counting.letGo()

        #expect(await opened == nil)
        #expect(mint.minted == 0)
        #expect(!fixture.shared.holds(fixture.id))
    }
}

/// The keychain a phone has before its first unlock, until the test unlocks it.
private final class LockableItems: KeychainItemStore, @unchecked Sendable {
    private let unlocked: SeededKeychainItems
    private let locked = Mutex(true)

    init(seed: [String: String]) {
        unlocked = SeededKeychainItems(seed: seed)
    }

    func unlock() { locked.withLock { $0 = false } }
    private var isLocked: Bool { locked.withLock { $0 } }

    func copy(query: [String: Any]) -> (status: OSStatus, data: Data?) {
        isLocked ? (errSecInteractionNotAllowed, nil) : unlocked.copy(query: query)
    }

    func add(attributes: [String: Any]) -> OSStatus {
        isLocked ? errSecInteractionNotAllowed : unlocked.add(attributes: attributes)
    }

    func update(query: [String: Any], attributes: [String: Any]) -> OSStatus {
        isLocked ? errSecInteractionNotAllowed : unlocked.update(query: query, attributes: attributes)
    }

    func delete(query: [String: Any]) -> OSStatus {
        isLocked ? errSecInteractionNotAllowed : unlocked.delete(query: query)
    }
}

@MainActor
@Suite("#4934 a background launch before the first unlock")
struct LockedBackgroundLaunchTests {
    @Test("a background launch on a locked phone leaves the shell's restore to run")
    func aLockedBackgroundLaunchDoesNotStickTheShell() async {
        let items = LockableItems(seed: ["refresh-token": "r"])
        let configuration = URLSessionTransport.defaultConfiguration()
        configuration.protocolClasses = [UnreachableServer.self]
        let startup = AuthStartup(
            emitter: CoreEvents().emitter,
            transportConfiguration: configuration,
            keychainItems: items,
            vaultFiles: VaultFiles(
                emitter: CoreEventEmitter { _ in },
                root: URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
                    .appendingPathComponent("s4934-locked-\(UUID().uuidString)", isDirectory: true)
            )
        )

        #expect(await startup.backgroundVault() == nil)
        items.unlock()
        await startup.begin()

        guard case .ready = startup.phase else {
            Issue.record("the shell's restore did not run: \(startup.phase)")
            return
        }
    }
}
