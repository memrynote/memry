import Foundation
import MemryCore
import SwiftUI

// Where the user was, so the next launch continues there: the vault, the tab,
// each tab's stack, and scroll offsets.
//
// `UserDefaults` rather than `@SceneStorage`: iOS drops scene storage when the
// user swipes the app away, which is the relaunch this exists for.
//
// Only ids, offsets, a local key verifier and the last vault's sealed name
// are stored. `UserDefaults` sits outside the vault's encryption. The
// sealed name is the registry's ciphertext, kept so an offline launch can name
// the vault it reopens (#5524). Sign-out clears it.
//
// Stack changes are written through on each change. Scroll offsets change on
// every frame, so they are held in memory and written when the app leaves the
// foreground (`flush()`), which comes before any swipe-away kill.

final class LaunchSnapshot: @unchecked Sendable {
    static let shared = LaunchSnapshot()

    struct VaultState: Codable, Equatable {
        var tab: String?
        var stacks: [String: Data] = [:]
        var scroll: [String: Double] = [:]
    }

    /// The registry's ciphertext of a vault name, never the name itself.
    struct SealedName: Codable, Equatable {
        var encryptedName: String
        var nameNonce: String
    }

    private struct Stored: Codable {
        var lastVault: String?
        /// Added for #5524; absent in snapshots older builds wrote.
        var lastVaultName: SealedName?
        /// Local only. Older launchSnapshot.v1 records may have just the sealed name.
        var lastVaultVerifier: String?
        var vaults: [String: VaultState] = [:]

        var summary: VaultSummary? {
            lastVault.map {
                VaultSummary(
                    id: $0, name: nil, encryptedName: lastVaultName?.encryptedName, nameNonce: lastVaultName?.nameNonce
                )
            }
        }
    }

    private static let key = "launchSnapshot.v1"
    private static let scrollLimit = 32
    private let defaults: UserDefaults
    private let lock = NSLock()
    private var stored: Stored
    private var dirty = false
    /// The vault the shell has open; every per-vault read and write goes here.
    private var current: String?

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        stored = defaults.data(forKey: Self.key)
            .flatMap { try? JSONDecoder().decode(Stored.self, from: $0) } ?? Stored()
    }

    // MARK: - Vault

    /// The vault open when the app was last used.
    var lastVault: String? { lock.withLock { stored.lastVault } }

    /// The vault open when the app was last used, as the registry row it was
    /// opened from with only its sealed name: what an offline launch reopens.
    var lastVaultSummary: VaultSummary? { lock.withLock { stored.summary } }

    /// A confirmed account key alone says nothing about a previous account's snapshot.
    func accountVault(store: (any SecureStore)?) -> VaultSummary? {
        let (summary, verifier) = lock.withLock { (stored.summary, stored.lastVaultVerifier) }
        guard let last = summary, let store else { return nil }
        if let verifier {
            guard let candidate = Self.verifier(for: last.id, store: store),
                  accountKeyVerifierMatches(local: candidate, server: verifier) else { return nil }
            return last
        }
        // Before the verifier, only the authenticated registry name bound the key to this id.
        do {
            guard let key = try store.get(key: .masterKey),
                  CoreVaultRegistry.opened([last], masterKey: key).first?.name != nil else { return nil }
            return last
        } catch {
            Log.secureStore.error("could not verify the cached vault", .code(ErrorMapping.userFacing(error).code))
            return nil
        }
    }

    static func verifier(for id: String, store: (any SecureStore)?) -> String? {
        do {
            guard let key = try store?.get(key: .masterKey) else { return nil }
            return try localVaultKeyVerifier(vaultKey: deriveVaultKey(masterKey: key), vaultId: id)
        } catch {
            Log.secureStore.error("could not derive the local vault verifier", .code(ErrorMapping.userFacing(error).code))
            return nil
        }
    }

    /// Opening a vault records its sealed name, never the opened name.
    func vaultOpened(_ summary: VaultSummary, verifier: String? = nil) {
        lock.withLock {
            current = summary.id
            if stored.lastVault != summary.id {
                stored.lastVaultName = nil
                stored.lastVaultVerifier = nil
            }
            if let verifier { stored.lastVaultVerifier = verifier }
            stored.lastVault = summary.id
            if let sealed = summary.encryptedName, let nonce = summary.nameNonce {
                stored.lastVaultName = SealedName(encryptedName: sealed, nameNonce: nonce)
            }
        }
        write()
    }

    /// Registration can bind the last local vault, but must never change the selection.
    func vaultRegistered(_ id: String, verifier: String) {
        let updated = lock.withLock {
            guard stored.lastVault == id else { return false }
            stored.lastVaultVerifier = verifier
            return true
        }
        if updated { write() }
    }

    /// The user asked to choose again: the next launch shows the list.
    func vaultClosed() {
        lock.withLock {
            current = nil
            stored.lastVault = nil
            stored.lastVaultName = nil
            stored.lastVaultVerifier = nil
        }
        write()
    }

    /// Only vaults still on the account keep a state.
    func prune(keeping ids: Set<String>) {
        lock.withLock {
            stored.vaults = stored.vaults.filter { ids.contains($0.key) }
            if let last = stored.lastVault, !ids.contains(last) {
                stored.lastVault = nil
                stored.lastVaultName = nil
                stored.lastVaultVerifier = nil
            }
        }
        write()
    }

    /// Sign-out: nothing about the account survives.
    func clear() {
        lock.withLock {
            current = nil
            stored = Stored()
            dirty = false
        }
        defaults.removeObject(forKey: Self.key)
    }

    // MARK: - Per vault

    var tab: String? { lock.withLock { state?.tab } }

    func setTab(_ tab: String) {
        guard update({ $0.tab = tab }) else { return }
        write()
    }

    func stack(_ name: String) -> Data? { lock.withLock { state?.stacks[name] } }

    func setStack(_ name: String, _ data: Data?) {
        guard update({ $0.stacks[name] = data }) else { return }
        write()
    }

    func stack<T: Decodable>(_ name: String, as type: T.Type) -> T? {
        stack(name).flatMap { try? JSONDecoder().decode(T.self, from: $0) }
    }

    func setStack<T: Encodable>(_ name: String, value: T) {
        setStack(name, try? JSONEncoder().encode(value))
    }

    func scroll(_ name: String) -> Double? { lock.withLock { state?.scroll[name] } }

    /// Held in memory until ``flush()``.
    func setScroll(_ name: String, _ offset: Double) {
        _ = update { vault in
            // One key per note ever opened would grow without bound; past a
            // handful, only the screen being scrolled keeps its offset.
            if vault.scroll[name] == nil, vault.scroll.count >= Self.scrollLimit {
                vault.scroll = vault.scroll.filter { !$0.key.hasPrefix("note.") }
            }
            vault.scroll[name] = offset > 0 ? offset : nil
        }
    }

    /// Writes held scroll offsets. Called when the scene leaves the foreground.
    func flush() {
        guard lock.withLock({ dirty }) else { return }
        write()
    }

    // MARK: - Storage

    /// Caller holds the lock.
    private var state: VaultState? {
        guard let current else { return nil }
        return stored.vaults[current] ?? VaultState()
    }

    /// `false` when no vault is open, so nothing is written under no scope.
    private func update(_ change: (inout VaultState) -> Void) -> Bool {
        lock.withLock {
            guard let current else { return false }
            var vault = stored.vaults[current] ?? VaultState()
            change(&vault)
            guard stored.vaults[current] != vault else { return false }
            stored.vaults[current] = vault
            dirty = true
            return true
        }
    }

    private func write() {
        let data: Data? = lock.withLock {
            dirty = false
            return try? JSONEncoder().encode(stored)
        }
        if let data { defaults.set(data, forKey: Self.key) }
    }
}

extension LaunchSnapshot {
    /// A `NavigationPath` stack. A route type this build no longer decodes
    /// restores as the root rather than failing.
    func path(_ name: String) -> NavigationPath {
        guard let representation = stack(name, as: NavigationPath.CodableRepresentation.self) else {
            return NavigationPath()
        }
        return NavigationPath(representation)
    }

    func setPath(_ name: String, _ path: NavigationPath) {
        // `nil` when a route on it is not `Codable`; the root is saved then.
        setStack(name, try? path.codable.map { try JSONEncoder().encode($0) })
    }
}

extension View {
    /// Restores this scroll view's offset under `name` once its content is
    /// tall enough to hold it, then records every change. `ready` is false
    /// while the content is still loading. `skip` ends the restore, for a
    /// screen that scrolls itself somewhere else, such as a note opened at a
    /// heading.
    func restoresScroll(
        _ name: String, ready: Bool = true, skip: Bool = false, in snapshot: LaunchSnapshot = .shared
    ) -> some View {
        modifier(ScrollRestoration(name: name, ready: ready, skip: skip, snapshot: snapshot))
    }
}

private struct ScrollRestoration: ViewModifier {
    let name: String
    let ready: Bool
    let skip: Bool
    let snapshot: LaunchSnapshot
    @State private var position = ScrollPosition(edge: .top)
    @State private var restored = false

    func body(content: Content) -> some View {
        content
            .scrollPosition($position)
            .onScrollGeometryChange(for: ScrollGeometry.self) { $0 } action: { _, geometry in
                let offset = geometry.contentOffset.y + geometry.contentInsets.top
                if restored {
                    snapshot.setScroll(name, offset)
                    return
                }
                guard let saved = snapshot.scroll(name) else {
                    restored = true
                    return
                }
                if abs(offset - saved) < 2 {
                    restored = true
                    return
                }
                // Content still loading: wait until the offset fits. A lazy
                // stack's estimated height can drop right after the jump and
                // clamp the offset, so jump again until it holds (#6703).
                let reachable = geometry.contentSize.height - geometry.containerSize.height
                    + geometry.contentInsets.top + geometry.contentInsets.bottom
                guard reachable >= saved else { return }
                position.scrollTo(y: saved)
            }
            // The user's own scrolling ends the restore.
            .onScrollPhaseChange { _, phase in
                if phase == .interacting { restored = true }
            }
            .onChange(of: skip, initial: true) { _, skip in
                if skip { restored = true }
            }
            // A screen that never grows tall enough gives up a moment after
            // its content loads, so the user's own scrolling is recorded from
            // then on. A cold iPad launch can spend longer than that moment
            // reading the note (#6703). Content that never loads gives up too.
            .task(id: ready) {
                do {
                    try await Task.sleep(for: .seconds(ready ? 2 : 20))
                } catch {
                    return
                }
                restored = true
            }
    }
}
