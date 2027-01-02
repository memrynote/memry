import Foundation
import MemryCore

// T155, and **T144's call site** (spec-defect 105).
//
// **Every vault open in this app goes through `VaultFiles.openingVault(_:open:)`
// and this is the only file that calls it.** Nothing in Rust can trigger the
// sidecar sweep: the core opens `data.db` and never calls back, and
// `crates/memry-core/src/seams/storage.rs` has no vocabulary for `-wal` or
// `-shm` at all. So the sweep can only be driven from the Swift side, and a
// convention at the call site is exactly what Phase 3 shipped five times and
// never ran. `openingVault` puts the sweep on the far side of the caller's own
// closure, and ``CoreVaultOpener`` is the one production caller.
//
// **On every open, not only the first.** A clean close deletes `-wal` and
// `-shm`; the next open creates new files, which get new attributes. The write
// -ahead log holds recent note content in plaintext (chapter 12 §12.1's text is
// what lands in it), so an open that skipped the sweep would leave that
// plaintext at whatever class the container default happened to be. Switching
// vaults drops the previous `Vault` handle, which closes its connection, which
// deletes its sidecars — so the *second* open of a vault the user came back to
// is not a hypothetical. `VaultOpeningTests` drives exactly that sequence.
//
// **No key is derived or stored here.** Chapter 01 §1.7: one vault key per
// account, no vault id in the derivation, and the read slice of `Vault`/`Notes`
// holds no key at all because decryption happened at pull time
// (`contracts/core-api.md`). Binding the **local** vault key verifier of
// §1.4.2 is a separate obligation with no home on iOS yet — see the report.

/// The account's vault registry, chapter 05 §5.1.
///
/// A one-method dependency rather than `AuthSessionProtocol` itself, for the
/// reason `AccountKeyMaterialSource` is one: the screen needs the list and
/// nothing else on that object, and a test that wants a scripted list should
/// not have to stub fourteen auth methods to express it.
protocol VaultRegistry: Sendable {
    /// - Returns: every vault on the account. **Empty means empty.** A list
    ///   that could not be read throws; the core refuses to `filter_map` a row
    ///   away, because a reader that did once reported "this account has no
    ///   vaults" against an account holding four.
    func vaults() async throws -> [VaultSummary]

    /// Names a row this registry listed before, with no request: what an
    /// offline launch shows for the vault it reopens (#5524).
    func named(_ row: VaultSummary) -> VaultSummary
}

extension VaultRegistry {
    func named(_ row: VaultSummary) -> VaultSummary { row }
}

/// The production registry: the core's own `GET /sync/vaults`.
struct CoreVaultRegistry: VaultRegistry {
    private let session: any AuthSessionProtocol
    private let copies: ResetVaultCopies?
    /// The account's master key, read when the list arrives. The registry
    /// holds every vault name sealed under the vault key, so without it a
    /// vault is shown by its placeholder rather than by ciphertext.
    private let masterKey: @Sendable () -> Data?

    init(session: any AuthSessionProtocol, copies: ResetVaultCopies? = nil, masterKey: @escaping @Sendable () -> Data? = { nil }) {
        self.session = session
        self.copies = copies
        self.masterKey = masterKey
    }

    /// Awaited directly and **not** put on `CoreExecutor` (spec-defect 90):
    /// `vaults()` suspends rather than blocks, and parking a queue thread on a
    /// network round trip would stall every blocking core call behind it.
    func vaults() async throws -> [VaultSummary] {
        // Thrown onward unchanged so `ErrorMapping` sees the real `ApiError`.
        // A 401 the refresh could not rescue must read as an expired session,
        // never as an account with no vaults.
        let rows: [VaultSummary]
        if let copies {
            rows = try await copies.load(session)
        } else {
            rows = try await session.vaults()
        }
        return Self.opened(rows, masterKey: masterKey())
    }

    func named(_ row: VaultSummary) -> VaultSummary {
        Self.opened([row], masterKey: masterKey()).first ?? row
    }

    /// Each sealed name opened, for the rows that carry one.
    ///
    /// A name that does not open stays absent, which the screen draws as
    /// "Unnamed vault". The ciphertext is never offered as a name.
    static func opened(_ rows: [VaultSummary], masterKey: Data?) -> [VaultSummary] {
        rows.map { row in
            guard row.name == nil,
                  let masterKey,
                  let sealed = row.encryptedName,
                  let nonce = row.nameNonce
            else { return row }
            var named = row
            named.name = decryptVaultName(
                masterKey: masterKey,
                vaultId: row.id,
                encryptedName: sealed,
                nameNonce: nonce
            )
            return named
        }
    }
}

/// Opening one vault's local database.
protocol VaultOpening: Sendable {
    func open(_ vaultId: String) async throws -> Vault
}

/// The production opener, and the seam's only caller.
struct CoreVaultOpener: VaultOpening {
    private let files: VaultFiles
    private let executor: CoreExecutor

    init(files: VaultFiles, executor: CoreExecutor) {
        self.files = files
        self.executor = executor
    }

    /// Prepare the directories, open, sweep the sidecars — in that order,
    /// with no way for this function to skip the third.
    ///
    /// `Vault.open` **blocks**: it runs the forward-only migrations, so its
    /// cost is a disk write rather than a round trip (`core-api.md`, the read
    /// slice). That is precisely what `CoreExecutor` is for, and it is why the
    /// call is not simply awaited. There is no Cancel over it either:
    /// `rust_future_cancel` appears zero times in the bindings (spec-defect
    /// 108), and a blocking call never had anything to cancel.
    ///
    /// The connection is still open when the closure returns, which is what
    /// makes the sweep find the `-wal` and `-shm` files rather than report
    /// success over an empty directory.
    func open(_ vaultId: String) async throws -> Vault {
        try await files.openingVault(vaultId) { directory in
            let path = directory.path
            let vault = try await executor.run { try Vault.open(vaultId: vaultId, directory: path) }
            // Where a cached attachment's relative `local_path` lives. Unset,
            // every picture resolved under the temp directory and read as
            // "could not be opened" over bytes that were on disk.
            AttachmentPaths.imagesDirectory = directory
                .appendingPathComponent(VaultFiles.imagesDirectoryName, isDirectory: true)
            return vault
        }
    }
}

/// One holder's claim on a vault ``SharedVaultOpener`` gave out. Releasing it
/// twice, or after ``SharedVaultOpener/releaseAll()``, does nothing.
struct VaultLease: Hashable, Sendable {
    let vaultId: String
    fileprivate let token: UInt64
}

/// A vault this process holds open, with its filler when it syncs, and the
/// lease the caller gives back when it lets go.
struct OpenedVault: Sendable {
    let vault: Vault
    let filler: (any VaultFilling)?
    let lease: VaultLease
}

/// The vaults open in this process: one handle and one filler each (#4934).
///
/// Invariant: an entry lives while any holder holds it; one `CoreVaultOpener`
/// open and one filler per vault id per process.
///
/// The shell and every background entry open through the one instance
/// `AuthStartup` builds. A background launch still connects a scene, and the
/// shell opens the same vault about 0.4 s after the background entry started
/// (#4933), so concurrent requests for one id share one open and the later
/// caller gets the handle the first one opened. Two handles would be two
/// connections and two sync drivers over one database.
///
/// Each ``open(_:named:mint:)`` takes a lease. The shell gives its lease back
/// on another vault, Switch vault and a failed open; a background pass gives
/// its lease back when the pass ends. Neither closes the vault under the
/// other. The entry goes with its last lease, or for every vault at sign-out
/// and revocation, and the next open of that id then goes through
/// ``CoreVaultOpener`` again and sweeps its new sidecars.
@MainActor
final class SharedVaultOpener {
    /// One vault's open, its filler and its holders.
    private final class Entry {
        let opening: Task<Vault, any Error>
        var vault: Vault?
        var filler: Task<any VaultFilling, any Error>?
        var leases: Set<UInt64> = []

        init(opening: Task<Vault, any Error>) {
            self.opening = opening
        }
    }

    private let inner: any VaultOpening
    private let files: VaultFiles?
    private var entries: [String: Entry] = [:]
    private var lastToken: UInt64 = 0

    /// - Parameter files: where the vaults live, for ``imagesDirectory(_:)``.
    ///   `nil` for a test opener that writes no directories.
    init(inner: any VaultOpening, files: VaultFiles? = nil) {
        self.inner = inner
        self.files = files
    }

    /// The vault's pictures folder, for the shell to show after any open,
    /// a joined one included. `nil` with no `files`; an id that opened has
    /// already passed `vaultDirectory`, so the lookup cannot fail.
    func imagesDirectory(_ vaultId: String) -> URL? {
        try? files?.vaultDirectory(vaultId).appendingPathComponent(VaultFiles.imagesDirectoryName, isDirectory: true)
    }

    /// An offline account reopen must not create an empty replacement for missing data.
    func hasLocalData(_ vaultId: String) -> Bool {
        guard let directory = try? files?.vaultDirectory(vaultId) else { return false }
        return FileManager.default.fileExists(atPath: directory.appendingPathComponent(VaultFiles.dataDatabaseName).path)
    }

    /// Whether a handle for the vault is held or being opened.
    func holds(_ vaultId: String) -> Bool { entries[vaultId] != nil }

    /// Opens the vault, then takes its filler when `mint` is given. The shell's
    /// open and a background open both run exactly this. The caller holds the
    /// vault until it releases the returned lease.
    func open(_ vaultId: String, named name: String, mint: (any VaultFillerMinting)?) async throws -> OpenedVault {
        let entry = entries[vaultId] ?? start(vaultId)
        lastToken += 1
        let lease = VaultLease(vaultId: vaultId, token: lastToken)
        entry.leases.insert(lease.token)
        do {
            let vault = try await entry.opening.value
            entry.vault = vault
            // Sign-out or revocation dropped the entry meanwhile, and wiped
            // the vault: nothing is handed out or filled over it.
            guard entries[vaultId] === entry else { throw CancellationError() }
            var filler: (any VaultFilling)?
            if let mint {
                filler = try await self.filler(of: entry, vault: vault, named: name, mint: mint)
                guard entries[vaultId] === entry else { throw CancellationError() }
            }
            return OpenedVault(vault: vault, filler: filler, lease: lease)
        } catch {
            // A failed open holds nothing, and the next request tries again.
            release(lease)
            throw error
        }
    }

    /// The vault's one filler, minted on the first request. Also the late mint
    /// for a vault that opened offline with none.
    func filler(
        for vault: Vault, id: String, named name: String, mint: any VaultFillerMinting
    ) async throws -> any VaultFilling {
        // A handle released meanwhile, or one this opener never gave out, gets
        // a filler of its own: caching it would hand the next handle a filler
        // over a closed database.
        guard let entry = entries[id], entry.vault === vault else {
            return try await mint.filler(for: vault, named: name)
        }
        return try await filler(of: entry, vault: vault, named: name, mint: mint)
    }

    /// The holder let go. The entry goes with its last lease, and the database
    /// closes once nothing references the handle.
    func release(_ lease: VaultLease) {
        guard let entry = entries[lease.vaultId], entry.leases.remove(lease.token) != nil else { return }
        if entry.leases.isEmpty { entries[lease.vaultId] = nil }
    }

    /// Sign-out and revocation: no entry may outlive the account's content,
    /// whoever holds it.
    func releaseAll() {
        entries = [:]
    }

    private func start(_ vaultId: String) -> Entry {
        let inner = inner
        let entry = Entry(opening: Task { try await inner.open(vaultId) })
        entries[vaultId] = entry
        return entry
    }

    private func filler(
        of entry: Entry, vault: Vault, named name: String, mint: any VaultFillerMinting
    ) async throws -> any VaultFilling {
        if let minting = entry.filler { return try await minting.value }
        let minting = Task { try await mint.filler(for: vault, named: name) }
        entry.filler = minting
        do {
            return try await minting.value
        } catch {
            if entry.filler == minting { entry.filler = nil }
            throw error
        }
    }
}
