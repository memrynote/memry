import Foundation
import MemryCore
import Synchronization
import Testing
import UIKit

@testable import Memry

// T159. The order of the destruction, and the two half-completed states.
//
// **What these assert is what is left, not what was called.** A test that says
// "the remover was invoked" passes with the removal deleted from the remover,
// which is the failure mode this whole task is about. So the fakes here are
// **working** ones — a store that really holds entries and really loses them, a
// recorder that really orders the two halves — and the assertions are over
// their state afterwards. `SignOutWipeTests` does the same thing against the
// real keychain and the real filesystem.

// MARK: - A core that can be made to refuse

/// Scripted `signOut` / `markRevoked`, recording into a shared order log.
///
/// Everything else traps. A fake that answered a call no test wrote down is the
/// shape that let five bugs through this phase.
private final class ScriptedSession: AuthSessionProtocol, @unchecked Sendable {
    private let log: OrderLog
    private let signOutResult: Result<AuthState, any Error>
    private let revokeResult: Result<AuthState, any Error>

    init(
        log: OrderLog,
        signOut: Result<AuthState, any Error> = .success(AuthState.signedOut),
        revoke: Result<AuthState, any Error> = .success(AuthState.revoked)
    ) {
        self.log = log
        signOutResult = signOut
        revokeResult = revoke
    }

    func signOut() async throws -> AuthState {
        log.record("keychain")
        return try signOutResult.get()
    }

    func markRevoked() throws -> AuthState {
        log.record("keychain")
        return try revokeResult.get()
    }

    func state() -> AuthState { .registered }
    func keyMaterial() async throws -> KeyMaterial { throw Untold() }
    func keyMaterialIfConfigured() async throws -> KeyMaterial? { throw Untold() }
    func completeAccountSetup(kdfSaltBase64: String, keyVerifier: String) async throws {
        throw Untold()
    }
    func vaults() async throws -> [VaultSummary] { throw Untold() }
    func refresh() async throws -> AuthState { throw Untold() }
    func registerDevice() async throws -> AuthState { throw Untold() }
    func renewSetupToken() async throws -> AuthState { throw Untold() }
    func requestEmailCode(email: String) async throws -> AuthState { throw Untold() }
    func resendEmailCode() async throws { throw Untold() }
    func restore() throws -> AuthState { throw Untold() }
    func verifyEmailCode(code: String) async throws -> AuthState { throw Untold() }
    func beginProviderSignIn(provider: AuthProvider) throws -> AuthState { throw Untold() }
    func abandonProviderSignIn() throws -> AuthState { throw Untold() }
    func completeProviderSignIn(idToken: String) async throws -> ProviderSignInOutcome { throw Untold() }
}

private struct Untold: Error {}

/// Which half of the destruction ran, in order.
///
/// A class around the `Mutex` rather than the `Mutex` itself: `Mutex` is
/// noncopyable, so it cannot be handed to two objects as a parameter.
private final class OrderLog: Sendable {
    private let entries = Mutex<[String]>([])

    func record(_ half: String) { entries.withLock { $0.append(half) } }
    var order: [String] { entries.withLock { $0 } }
}

/// A remover that records into the same log and can be made to fail.
///
/// A class rather than a struct only because `any Error` is not `Sendable` and
/// `VaultContentRemoval` is.
private final class ScriptedContent: VaultContentRemoval, @unchecked Sendable {
    private let log: OrderLog
    private let failure: (any Error)?
    private let survivor: String?

    init(log: OrderLog, failure: (any Error)? = nil, survivor: String? = nil) {
        self.log = log
        self.failure = failure
        self.survivor = survivor
    }

    func survivingVault() -> String? { survivor }

    @discardableResult
    func removeAllVaultContent() throws -> Int {
        log.record("files")
        if let failure { throw failure }
        return 2
    }
}

private func executor() -> CoreExecutor { CoreExecutor(label: "t159-service-tests") }

extension KeyWindowSuites {
    @Suite("T159 sign-out ordering and half-completed states")
    struct SignOutServiceTests {
        /// **The order.** The keys are what makes everything else reachable —
        /// chapter 01 §1.7 derives every vault key from the master key and the two
        /// tokens re-download the account — so the keychain goes first and the
        /// files follow. Reversed, a failure between the two leaves a phone with
        /// no notes and a working session.
        @Test("the five keychain entries go before the files, never after")
        func keysGoBeforeFiles() async throws {
            let log = OrderLog()
            let service = SignOutService(
                session: ScriptedSession(log: log),
                content: ScriptedContent(log: log),
                executor: executor()
            )

            let wipe = try await service.signOut()

            #expect(log.order == ["keychain", "files"])
            #expect(wipe.reason == .signedOutByUser)
            #expect(wipe.state == .signedOut)
            #expect(wipe.isComplete)
        }

        @Test("C2: sign-out and revocation clear AccountKeyConfirmationStore")
        func signOutAndRevocationClearKeyConfirmation() async throws {
            let confirmation = AccountKeyConfirmationStore(
                defaults: try #require(UserDefaults(suiteName: "signout-confirm-\(UUID().uuidString)"))
            )
            confirmation.markConfirmed(keyVerifier: "v1")
            let log = OrderLog()
            let service = SignOutService(
                session: ScriptedSession(log: log),
                content: ScriptedContent(log: log),
                executor: executor(),
                keyConfirmation: confirmation
            )

            _ = try await service.signOut()
            #expect(!confirmation.isConfirmed)
            #expect(confirmation.confirmedVerifier == nil)

            confirmation.markConfirmed(keyVerifier: "v2")
            _ = try await service.markRevoked()
            #expect(!confirmation.isConfirmed)
            #expect(confirmation.confirmedVerifier == nil)
        }

        @Test("a sign-out erases the keys typed after ⌘N that were not stored yet")
        @MainActor
        func signOutErasesTheNewNoteKeys() async throws {
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("new-note-keys-\(UUID().uuidString).json")
            defer { try? FileManager.default.removeItem(at: url) }
            let journal = NewNoteJournal(url: url)
            journal.record(NewNoteJournal.Entry(hold: "h", vault: "v1", at: 0, keys: "milk"))
            let log = OrderLog()
            let service = SignOutService(
                session: ScriptedSession(log: log),
                content: ScriptedContent(log: log),
                executor: executor(),
                newNotes: { NotesLinks(seeds: NewNoteSeeds(journal: journal)) }
            )

            _ = try await service.signOut()

            #expect(!FileManager.default.fileExists(atPath: url.path))
            #expect(NewNoteJournal(url: url).stranded(in: "v1").isEmpty)
        }

        /// REVIEW-5087 #1: the parked request stayed in `NotesLinks`, and the next
        /// account's Notes page made a note in its vault for the old account's keys.
        @Test("a sign-out drops a parked ⌘N and its keys: the next account makes no note for them")
        @MainActor
        func signOutDropsAParkedNewNote() async throws {
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("new-note-keys-\(UUID().uuidString).json")
            defer { try? FileManager.default.removeItem(at: url) }
            let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 400, height: 400))
            window.rootViewController = UIViewController()
            window.isHidden = false
            let links = NotesLinks(seeds: NewNoteSeeds(journal: NewNoteJournal(url: url)))
            let log = OrderLog()
            let service = SignOutService(
                session: ScriptedSession(log: log),
                content: ScriptedContent(log: log),
                executor: executor(),
                newNotes: { links }
            )

            links.requestNewNote(window: window)
            let holder = try #require(window.subviews.first { $0.isFirstResponder } as? UIKeyInput)
            holder.insertText("milk")
            links.parkNewNote()
            #expect(FileManager.default.fileExists(atPath: url.path), "parked keys are journaled")
            _ = try await service.signOut()

            #expect(links.takeNewNote() == nil)
            #expect(!FileManager.default.fileExists(atPath: url.path))
        }

        /// REVIEW-5087 #2: the unattached local vault survives a sign-out, and so
        /// do the keys journaled for it.
        @Test("a sign-out keeps the journaled keys of the local vault that survives it")
        @MainActor
        func signOutKeepsTheSurvivingVaultsKeys() async throws {
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("new-note-keys-\(UUID().uuidString).json")
            defer { try? FileManager.default.removeItem(at: url) }
            let journal = NewNoteJournal(url: url)
            journal.record(NewNoteJournal.Entry(hold: "a", vault: "account", at: 0, keys: "milk"))
            journal.record(NewNoteJournal.Entry(hold: "l", vault: "local", at: 0, keys: "eggs"))
            let log = OrderLog()
            let service = SignOutService(
                session: ScriptedSession(log: log),
                content: ScriptedContent(log: log, survivor: "local"),
                executor: executor(),
                newNotes: { NotesLinks(seeds: NewNoteSeeds(journal: journal)) }
            )

            _ = try await service.signOut()

            let relaunched = NewNoteJournal(url: url)
            #expect(relaunched.stranded(in: "account").isEmpty)
            #expect(relaunched.stranded(in: "local").map(\.keys) == ["eggs"])
        }

        /// The locked-keychain case, and the reason the order is what it is: a
        /// phone that has not been unlocked since boot reads `Locked`, not
        /// "absent" (`Keychain`'s header, chapter 02 §2.14). Nothing may be
        /// destroyed for a refusal that will pass.
        @Test("a core call that refuses removes nothing at all")
        func aRefusedCoreCallRemovesNothing() async throws {
            let log = OrderLog()
            let service = SignOutService(
                session: ScriptedSession(log: log, signOut: .failure(SecureStoreError.Locked)),
                content: ScriptedContent(log: log),
                executor: executor()
            )

            await #expect(throws: SecureStoreError.self) { try await service.signOut() }

            // The keychain attempt happened; the filesystem never did.
            #expect(log.order == ["keychain"])
        }

        /// The other half: the keys are gone, so the user **is** signed out, and
        /// saying otherwise would invite them to retry something that already
        /// happened. The residue is a notice beside a completed sign-out.
        @Test("files that survive still leave the user signed out, with a notice")
        func filesThatSurviveAreReportedButDoNotUndoTheSignOut() async throws {
            let log = OrderLog()
            let service = SignOutService(
                session: ScriptedSession(log: log),
                content: ScriptedContent(log: log, failure: StorageError.Failed(what: "no")),
                executor: executor()
            )

            let wipe = try await service.signOut()

            #expect(wipe.state == .signedOut)
            #expect(!wipe.isComplete)
            #expect(wipe.residue == AccountCopy.contentSurvived)
            // Not the mapped `StorageError` sentence: "close Memry and open it
            // again" describes a database this app is still trying to use.
            #expect(wipe.residue?.code != "storage.failed")
            // And it offers the retry that genuinely exists.
            #expect(wipe.residue?.recourse == .retry)
        }

        /// FR-026's half. `mark_revoked` is **blocking** (spec-defect 90) and its
        /// content removal is on the other side of the value the revoked screen is
        /// built from, which is what makes data-model §C.1's "removed **before**
        /// this is shown" structural rather than remembered.
        @Test("a revocation removes the same things and says why")
        func aRevocationRemovesTheSameThings() async throws {
            let log = OrderLog()
            let service = SignOutService(
                session: ScriptedSession(log: log),
                content: ScriptedContent(log: log),
                executor: executor()
            )

            let wipe = try await service.markRevoked()

            #expect(log.order == ["keychain", "files"])
            #expect(wipe.reason == .deviceRevoked)
            #expect(wipe.state == .revoked)
            #expect(wipe.isComplete)
        }

        /// A revocation that could not run its destruction must not produce the
        /// revoked screen: that screen's copy says the vault copy has been removed,
        /// and `DESIGN.md` requires the sentence to be true wherever it is read.
        @Test("a revocation whose keychain half fails produces no revoked screen")
        func aRefusedRevocationProducesNothingToRender() async throws {
            let log = OrderLog()
            let service = SignOutService(
                session: ScriptedSession(log: log, revoke: .failure(SecureStoreError.Locked)),
                content: ScriptedContent(log: log),
                executor: executor()
            )

            await #expect(throws: SecureStoreError.self) { try await service.markRevoked() }

            #expect(log.order == ["keychain"])
        }

        // MARK: The widget snapshot (#4922)

        /// The snapshot names the vault and, with content on, its titles. Both
        /// ways out of the account leave the app group without it, also when
        /// the local vault survives: that vault writes its own when it opens.
        @Test("sign-out and revocation leave no widget snapshot, a surviving local vault included",
              arguments: [false, true])
        func theWidgetSnapshotGoes(revoked: Bool) async throws {
            let group = try TemporaryGroup()
            try group.store.write(sampleMeta())
            let log = OrderLog()
            let service = SignOutService(
                session: ScriptedSession(log: log),
                content: ScriptedContent(log: log, survivor: "local"),
                executor: executor(),
                widgets: group.store
            )

            _ = revoked ? try await service.markRevoked() : try await service.signOut()

            #expect(!FileManager.default.fileExists(atPath: group.folder.path))
            #expect(try group.allBytes().isEmpty)
        }

        @Test("a sign-out the core refused keeps the widget snapshot")
        func aRefusedSignOutKeepsTheWidgetSnapshot() async throws {
            let group = try TemporaryGroup()
            try group.store.write(sampleMeta())
            let log = OrderLog()
            let service = SignOutService(
                session: ScriptedSession(log: log, signOut: .failure(SecureStoreError.Locked)),
                content: ScriptedContent(log: log),
                executor: executor(),
                widgets: group.store
            )

            await #expect(throws: SecureStoreError.self) { try await service.signOut() }

            #expect(group.store.read(WidgetMeta.self).value == sampleMeta())
        }

        @Test("files that survive the wipe do not keep the widget snapshot")
        func aFailedVaultRemovalStillClearsTheWidgetSnapshot() async throws {
            let group = try TemporaryGroup()
            try group.store.write(sampleMeta())
            let log = OrderLog()
            let service = SignOutService(
                session: ScriptedSession(log: log),
                content: ScriptedContent(log: log, failure: CocoaError(.fileWriteNoPermission)),
                executor: executor(),
                widgets: group.store
            )

            let wipe = try await service.signOut()

            #expect(!wipe.isComplete)
            #expect(!FileManager.default.fileExists(atPath: group.folder.path))
        }

        @Test("sign-out and revocation clear the shared decoded image thumbnail cache")
        func signOutAndRevocationClearImageThumbnailCache() async throws {
            let group = try TemporaryGroup()
            // Stored outside `group.folder` so the file still exists on disk after
            // wipe; this proves the RAM cache itself was purged, not just stat().
            let file = FileManager.default.temporaryDirectory
                .appendingPathComponent("t159-thumb-cache-\(UUID().uuidString).png")
            defer { try? FileManager.default.removeItem(at: file) }
            let png = try #require(
                Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
            )
            try png.write(to: file)

            _ = try #require(await ImageThumbnailCache.shared.load(url: file, maxPixelSize: 132))
            #expect(ImageThumbnailCache.shared.cached(url: file, maxPixelSize: 132) != nil)

            let log = OrderLog()
            let service = SignOutService(
                session: ScriptedSession(log: log),
                content: ScriptedContent(log: log),
                executor: executor(),
                widgets: group.store
            )
            _ = try await service.signOut()
            #expect(FileManager.default.fileExists(atPath: file.path))
            #expect(ImageThumbnailCache.shared.cached(url: file, maxPixelSize: 132) == nil)

            _ = try #require(await ImageThumbnailCache.shared.load(url: file, maxPixelSize: 132))
            #expect(ImageThumbnailCache.shared.cached(url: file, maxPixelSize: 132) != nil)

            _ = try await service.markRevoked()
            #expect(FileManager.default.fileExists(atPath: file.path))
            #expect(ImageThumbnailCache.shared.cached(url: file, maxPixelSize: 132) == nil)
        }
    }
}

// MARK: - Detection

@Suite("T159 revocation detection")
struct RevocationWatchTests {
    /// **The classifier is the dangerous part, not the deletion.** Too wide and
    /// a 503 wipes a working install; too narrow and a revoked phone keeps
    /// showing a vault it was told had gone.
    @Test("only the two shapes the core can deliver a revocation in are one")
    func onlyARealRevocationCounts() {
        #expect(RevocationSignal.isRevocation(ApiError.DeviceRevoked(message: "revoked")))
        #expect(RevocationSignal.isRevocation(AuthError.Api(source: ApiError.DeviceRevoked(message: "revoked"))))

        #expect(!RevocationSignal.isRevocation(ApiError.Unauthorized(code: "AUTH_INVALID_TOKEN", message: "no")))
        #expect(!RevocationSignal.isRevocation(ApiError.RateLimited(retryAfterS: 60, message: "slow down")))
        #expect(!RevocationSignal.isRevocation(AuthError.SessionExpired))
        #expect(!RevocationSignal.isRevocation(SecureStoreError.Locked))
        #expect(!RevocationSignal.isRevocation(StorageError.Failed(what: "disk")))
        #expect(!RevocationSignal.isRevocation(CancellationError()))
    }

    /// FR-026, and the reason the watch awaits its handler: the content is gone
    /// **before** the caller's error handling runs, so the screen that renders
    /// `api.deviceRevoked` — "its copy of your vault has been removed" — is not
    /// making a claim about work that has not happened.
    @Test("a revocation wipes this device before the error reaches the caller")
    func theWipeHappensBeforeTheErrorIsRethrown() async throws {
        let wiped = Flag()
        let watch = RevocationWatch(session: RevokingSession(), onSessionExpired: {}) {
            wiped.raise()
            return true
        }

        await #expect(throws: ApiError.self) { try await watch.vaults() }

        #expect(wiped.isRaised)
    }

    /// **The break that matters most.** Every other failure a phone meets is
    /// one of these, and a matcher that answered `true` for any of them would
    /// destroy a working install on a dropped connection.
    @Test("an ordinary failure deletes nothing")
    func anOrdinaryFailureDeletesNothing() async throws {
        let wiped = Flag()
        let refusal = ApiError.Unauthorized(code: "AUTH_INVALID_TOKEN", message: "no")
        let watch = RevocationWatch(session: RevokingSession(error: refusal), onSessionExpired: {}) {
            wiped.raise()
            return true
        }

        await #expect(throws: ApiError.self) { try await watch.vaults() }

        #expect(!wiped.isRaised)
    }

    /// Chapter 02 §2.10 records fifteen demand-driven callers meeting one dead
    /// token. Fifteen racing deletions of one directory would mostly report a
    /// failure meaning "somebody else already did this".
    @Test("many calls meeting one revocation wipe once")
    func oneWipePerRevocation() async throws {
        let wipes = Counter()
        let watch = RevocationWatch(session: RevokingSession(), onSessionExpired: {}) {
            wipes.increment()
            return true
        }

        _ = try? await watch.vaults()
        _ = try? await watch.keyMaterial()
        _ = try? await watch.refresh()

        #expect(wipes.count == 1)
    }

    /// A destruction that could not run is not "handled". Latching on it would
    /// leave a revoked phone holding its vault until it was relaunched, and the
    /// failure it latched on — a locked keychain — passes by itself.
    @Test("a wipe that did not run is retried on the next refusal")
    func aFailedWipeDoesNotLatch() async throws {
        let attempts = Counter()
        let watch = RevocationWatch(session: RevokingSession(), onSessionExpired: {}) {
            attempts.increment()
            return false
        }

        _ = try? await watch.vaults()
        _ = try? await watch.vaults()

        #expect(attempts.count == 2)
    }

    /// A refused refresh ends the session in the core, and the phone must ask
    /// for a sign-in instead of showing the call's failure over a session no
    /// call can use (chapter 02 §2.10). Published before the error is rethrown,
    /// and nothing is deleted for it.
    @Test("a session the core ended is published before the error is rethrown")
    func anExpiredSessionIsPublished() async throws {
        let published = Flag()
        let wiped = Flag()
        let refusal = ApiError.Unauthorized(code: "AUTH_INVALID_TOKEN", message: "no")
        let watch = RevocationWatch(
            session: RevokingSession(error: refusal, state: .sessionExpired),
            onSessionExpired: { published.raise() }
        ) {
            wiped.raise()
            return true
        }

        await #expect(throws: ApiError.self) { try await watch.vaults() }

        #expect(published.isRaised)
        #expect(!wiped.isRaised)
    }

    /// A wait is not a verdict: a refresh the latch is holding back, or one
    /// that never reached the server, leaves the session registered and the
    /// screen where it is.
    @Test("a failure that leaves the session registered publishes nothing")
    func aWaitPublishesNothing() async throws {
        let published = Flag()
        let wait = ApiError.RateLimited(retryAfterS: 60, message: "refresh is blocked")
        let watch = RevocationWatch(session: RevokingSession(error: wait), onSessionExpired: { published.raise() }) {
            true
        }

        await #expect(throws: ApiError.self) { try await watch.vaults() }

        #expect(!published.isRaised)
    }

    /// The watch decides nothing about what the user sees: `ErrorMapping` is
    /// still the only place a sentence is made (Constitution II).
    @Test("the original error is rethrown unchanged")
    func theErrorIsRethrownUnchanged() async throws {
        let watch = RevocationWatch(session: RevokingSession(), onSessionExpired: {}) { true }

        var raised: (any Error)?
        do {
            _ = try await watch.vaults()
        } catch {
            raised = error
        }

        let mapped = ErrorMapping.userFacing(try #require(raised))
        #expect(mapped.code == "api.deviceRevoked")
    }
}

@Suite("T159 what the account shell puts around the app")
struct AccountPresentationTests {
    /// The revoked screen replaces the app, from the one state it belongs to.
    @Test("revoked replaces everything, and nothing else does")
    func revokedReplacesTheScreen() {
        #expect(AccountPresentation.of(state: .revoked, hasNotice: false) == .revoked)
        #expect(AccountPresentation.of(state: .registered, hasNotice: false) != .revoked)
    }

    /// Offered only where `sign_out` is an edge (`api/auth.rs`'s table).
    /// Anywhere else the one possible answer is `auth.invalidState`, which tells
    /// the user nothing they did wrong.
    @Test("the way out is offered from the two states the core accepts it from")
    func theWayOutIsOfferedWhereItWorks() {
        #expect(AccountPresentation.of(state: .registered, hasNotice: false) == .wayOut)
        #expect(AccountPresentation.of(state: .sessionExpired, hasNotice: false) == .wayOut)

        #expect(AccountPresentation.of(state: .signedOut, hasNotice: false) == .plain)
        #expect(AccountPresentation.of(state: .setupPending, hasNotice: false) == .plain)
        #expect(AccountPresentation.of(state: .setupExpired, hasNotice: false) == .plain)
        #expect(AccountPresentation.of(state: .awaitingOtp(email: "a@b.c"), hasNotice: false) == .plain)
    }

    /// **The notice that would otherwise be rendered nowhere.** A sign-out that
    /// left content behind ends in `SignedOut`, which is exactly the state where
    /// the control is not offered — so a shell keyed only on "can sign out"
    /// would swallow the one sentence that says part of the copy survived.
    @Test("a notice survives into the state the sign-out left the user in")
    func aNoticeOutlivesTheStateThatProducedIt() {
        #expect(AccountPresentation.of(state: .signedOut, hasNotice: true) == .noticeOnly)
        #expect(AccountPresentation.of(state: .signedOut, hasNotice: false) == .plain)
    }
}

/// One bit and one count, shared with a `@Sendable` closure. Same reason as
/// ``OrderLog``: a `Mutex` cannot be captured across one.
private final class Flag: Sendable {
    private let value = Mutex<Bool>(false)
    func raise() { value.withLock { $0 = true } }
    var isRaised: Bool { value.withLock { $0 } }
}

private final class Counter: Sendable {
    private let value = Mutex<Int>(0)
    func increment() { value.withLock { $0 += 1 } }
    var count: Int { value.withLock { $0 } }
}

/// A session whose every network call fails the same way.
private final class RevokingSession: AuthSessionProtocol, @unchecked Sendable {
    private let error: any Error
    private let current: AuthState

    init(error: any Error = ApiError.DeviceRevoked(message: "revoked"), state: AuthState = .registered) {
        self.error = error
        current = state
    }

    func vaults() async throws -> [VaultSummary] { throw error }
    func keyMaterial() async throws -> KeyMaterial { throw error }
    func keyMaterialIfConfigured() async throws -> KeyMaterial? { throw error }
    func completeAccountSetup(kdfSaltBase64: String, keyVerifier: String) async throws {
        throw error
    }
    func refresh() async throws -> AuthState { throw error }

    func state() -> AuthState { current }
    func markRevoked() throws -> AuthState { .revoked }
    func signOut() async throws -> AuthState { .signedOut }
    func registerDevice() async throws -> AuthState { throw error }
    func renewSetupToken() async throws -> AuthState { throw error }
    func requestEmailCode(email: String) async throws -> AuthState { throw error }
    func resendEmailCode() async throws { throw error }
    func restore() throws -> AuthState { .registered }
    func verifyEmailCode(code: String) async throws -> AuthState { throw error }
    func beginProviderSignIn(provider: AuthProvider) throws -> AuthState { throw error }
    func abandonProviderSignIn() throws -> AuthState { throw error }
    func completeProviderSignIn(idToken: String) async throws -> ProviderSignInOutcome { throw error }
}
