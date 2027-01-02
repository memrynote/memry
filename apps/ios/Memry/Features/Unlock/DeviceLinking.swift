import Foundation
import MemryCore
import Observation

// The scan and comparison share one linking session.
// Linking replaces the recovery phrase, not sign-in (`AuthState.registered` routes here)
// and supplies the master key without registering a new device.
// The shell drives `CodeCapture` (spec-defect 107) and passes decoded strings unread to
// `DeviceLink.scan(qrPayload:)` so the core remains the sole parser.
// The shell owns the 3 s poll timer (§3.9, 20 req / 60 s against §3.4's cap of 30) and
// honours `PollBudgetExhausted` via `retryInMs`. In-flight `scan`/`pollOnce` calls are
// uncancellable (spec-defect 108); `stop()` stops the timer and calls blocking `cancel()`
// to zero subkeys. No payload, secret, session id or SAS code reaches `Log`.

@MainActor
@Observable
final class DeviceLinkingViewModel {
    /// Where the flow is. Eight cases, and the four that a §3.12 failure can
    /// end in are deliberately not one: an expired window, a refused link, a
    /// code that was never a Memry code and a phone that is already linked are
    /// four different facts about four different next actions.
    enum Phase: Equatable {
        /// Nothing started. Scan, or paste the code.
        case idle
        /// The camera is running. Abandonable — this is the shell's own call.
        case scanning
        /// `DeviceLink.scan` is in flight. **Not** abandonable, and no screen
        /// pretends otherwise.
        case submitting
        /// The SAS is on screen and the timer is polling.
        case confirming
        case finalizing
        /// §3.4's window closed. Its own state, not a failure of the user's
        /// eyesight, and not something a retry of the same code can fix.
        case expired
        /// The link ended and cannot continue. ``error`` says why.
        case failed
        /// The master key is in the secure store.
        case linked
        /// This phone already holds the account's master key, so there is
        /// nothing to link and a second link would mint a duplicate
        /// registration against the account's 50-device budget.
        case alreadyLinked
    }

    /// §3.4's budget is 30 requests per 60 seconds per session. Desktop polls
    /// every 3 s, which is 20 per 60 s; matching it stays comfortably inside a
    /// cap a client that cannot count its own requests could not honour.
    static let pollInterval = Duration.seconds(3)
    /// How long "Checking that code" waits for `DeviceLink.scan` before the
    /// screen gives the user their buttons back. The call itself cannot be
    /// cancelled (spec-defect 108); its late answer is dropped.
    static let answerTimeout = Duration.seconds(15)

    private(set) var phase: Phase = .idle
    /// §3.6's six decimal digits, shown on both screens. Not key material: a
    /// 19.93-bit fingerprint of a shared secret that is itself discarded.
    private(set) var sasCode: String?
    /// The server's `expiresAt`, epoch seconds (§3.4). Rendered from this
    /// rather than from 300, because the server chooses it.
    private(set) var expiresAt: Int64?
    /// §3.10's transferred list, empty when the computer sent no block.
    private(set) var vaults: [VaultSummary] = []
    private(set) var error: UserFacingError?
    var revocationWatch: RevocationWatch?
    var onRecoveryFailure: (() -> Void)?
    /// Set only once the master key is in the secure store.
    private(set) var isLinked = false
    /// Set while the camera is paused mid-scan (#4344): another app shares
    /// the screen or holds the camera. The scan keeps running and picks up
    /// when the camera is back; the screen says why and offers the code field.
    private(set) var cameraInterruption: CameraInterruption?
    /// The running camera, for the viewfinder. Set only while scanning.
    private(set) var preview: CameraPreview?
    /// What the user pastes when the camera cannot be used. First-class: the
    /// simulator and CI have no camera at all (research R13).
    var typedPayload = ""

    private let link: any DeviceLinkProtocol
    private let capture: any CodeCapture
    private let secureStore: any SecureStore
    private let executor: CoreExecutor
    private let keyConfirmation: AccountKeyConfirmationStore
    private let now: @Sendable () -> Date
    private let notifications: NotificationCenter
    private let wait: @Sendable (Duration) async throws -> Void
    private var pollTask: Task<Void, Never>?
    private var cameraTask: Task<String, any Error>?
    /// Bumped by each submission and by giving up on one, so an answer that
    /// arrives for an abandoned submission is recognised and dropped.
    private var submission = 0

    init(
        link: any DeviceLinkProtocol,
        capture: any CodeCapture,
        secureStore: any SecureStore,
        executor: CoreExecutor,
        keyConfirmation: AccountKeyConfirmationStore = .shared,
        now: @escaping @Sendable () -> Date = { Date() },
        notifications: NotificationCenter = .default,
        wait: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) {
        self.notifications = notifications
        self.wait = wait
        self.link = link
        self.capture = capture
        self.secureStore = secureStore
        self.executor = executor
        self.keyConfirmation = keyConfirmation
        self.now = now
        (capture as? QRCodeScanner)?.onPreview { [weak self] preview in
            Task { @MainActor in
                guard self?.phase == .scanning else { return }
                self?.preview = preview
            }
        }
    }

    // MARK: - What the screens show

    var isWorking: Bool { phase == .scanning || phase == .submitting }

    var canSubmitTypedPayload: Bool { !isWorking && !typedPayload.isEmpty }

    /// `DESIGN.md`: an error with no mapping renders an identifying code.
    var visibleErrorCode: String? {
        guard let error, error.code == ErrorMapping.unrecognised.code else { return nil }
        return error.code.description
    }

    /// The window, in whole minutes, honestly and coarsely.
    ///
    /// `DESIGN.md` refuses "43 seconds remain", and a code that visibly ticks
    /// is manufactured urgency over a comparison the user should take their
    /// time with. `nil` once the window is gone, which the screen renders as
    /// ``Phase/expired`` rather than as "0 minutes".
    var minutesRemaining: Int? {
        guard let expiresAt else { return nil }
        let seconds = expiresAt - Int64(now().timeIntervalSince1970)
        guard seconds > 0 else { return nil }
        return max(1, Int((seconds + 59) / 60))
    }

    // MARK: - Starting

    /// The T154 edge case, checked **before** anything is scanned.
    ///
    /// Chapter 01 §1.6 stores one master key per account, so a phone that
    /// holds one is already linked for every vault. Re-running the flow would
    /// re-fetch a key it has, and the surrounding routing would then treat the
    /// device as newly unlocked — the account is at 21 of 50 devices and a
    /// duplicate is permanent. So this resolves to the existing registration:
    /// no camera, no core call, no request.
    ///
    /// A keychain read that **throws** is not "no key" —
    /// `errSecInteractionNotAllowed` is a phone not unlocked since boot — and
    /// answering "already linked" to it would strand the only screen that
    /// could recover. "Could not tell" therefore answers `false`, exactly as
    /// `AuthStartup.isAlreadyUnlocked()` does.
    func begin() {
        if holdsMasterKey() {
            phase = .alreadyLinked
            Log.auth.notice("device linking skipped: this phone already holds the master key")
        }
    }

    private func holdsMasterKey() -> Bool {
        do {
            return try secureStore.get(key: .masterKey) != nil
        } catch {
            let mapped = ErrorMapping.userFacing(error)
            Log.secureStore.error("could not tell whether the master key is present", .code(mapped.code))
            return false
        }
    }

    // MARK: - The camera path

    /// Asks for the camera, then scans. Two calls, because the seam's `scan()`
    /// never prompts — the trait has a separate `requestPermission` and a scan
    /// that prompted would put a system alert up at a moment nobody chose.
    ///
    /// A camera that cannot be used renders as the reason it cannot be used.
    /// It must never render as "no code found": an absent scanner and an
    /// unreadable code are different facts, and the manual field stays offered
    /// either way.
    func scanWithCamera() async {
        guard !isWorking, phase != .alreadyLinked else { return }
        error = nil
        phase = .scanning
        cameraInterruption = nil
        let observers = CameraInterruption.observe(in: notifications) { [weak self] in self?.cameraInterruption = $0 }
        let task = Task { [capture] in
            let permission = await capture.requestPermission()
            guard !Task.isCancelled else { throw CaptureError.Cancelled }
            switch permission {
            case .granted: return try await capture.scan()
            case .restricted: throw CaptureError.Restricted
            case .denied, .notAsked: throw CaptureError.NotPermitted
            }
        }
        cameraTask = task
        let scanned = await task.result
        cameraTask = nil
        observers.forEach(notifications.removeObserver)
        cameraInterruption = nil
        preview = nil
        if task.isCancelled {
            phase = .idle
            return
        }
        switch scanned {
        case let .success(payload): await submit(payload)
        case let .failure(error): record(error, phase: .idle)
        }
    }

    /// Stops a running camera scan. The seam resumes its own suspended call
    /// with `CaptureError.Cancelled`, which is silent copy: the user's own
    /// decision is not news.
    func stopScanning() {
        guard phase == .scanning else { return }
        cameraTask?.cancel()
        capture.cancel()
    }

    // MARK: - The manual path

    /// The fallback, and it is the real one. Handed over **verbatim**: the
    /// core is the parser (Constitution I), and a shell that trimmed or
    /// pre-judged the string would be a second, weaker parser of a
    /// security-relevant format.
    func submitTypedPayload() async {
        guard canSubmitTypedPayload else { return }
        await submit(typedPayload)
    }

    private func submit(_ payload: String) async {
        // The T154 edge again, at the last gate before a request. A phone that
        // acquired the key between `begin()` and here still must not link.
        guard !holdsMasterKey() else {
            phase = .alreadyLinked
            Log.auth.notice("device linking refused: this phone already holds the master key")
            return
        }
        error = nil
        phase = .submitting
        submission += 1
        let mine = submission
        let watchdog = Task { [weak self, wait] in
            guard (try? await wait(Self.answerTimeout)) != nil else { return }
            self?.giveUp(on: mine)
        }
        defer { watchdog.cancel() }
        do {
            let scan = try await link.scan(qrPayload: payload)
            guard submission == mine else { return await dropLateAnswer() }
            sasCode = scan.sasCode
            expiresAt = scan.expiresAt
            typedPayload = ""
            phase = .confirming
            Log.auth.notice("device linking scan accepted")
            startPolling()
        } catch let raised as LinkingError {
            guard submission == mine else { return }
            record(raised, phase: phaseAfterScanFailure(raised))
        } catch {
            guard submission == mine else { return }
            record(error, phase: .failed)
        }
    }

    /// The scan took too long: the screen goes back to scannable with a
    /// reason and a retry, instead of a spinner with no way out.
    private func giveUp(on attempt: Int) {
        guard submission == attempt, phase == .submitting else { return }
        submission += 1
        error = ErrorMapping.linkingNoAnswer
        phase = .idle
        Log.auth.error("device linking scan got no answer", .code(ErrorMapping.linkingNoAnswer.code))
    }

    /// A scan answered after the screen gave up on it. Its session is
    /// dropped so the next code starts clean, unless a newer one is running.
    private func dropLateAnswer() async {
        Log.auth.notice("device linking dropped a late scan answer")
        guard phase != .submitting, phase != .confirming else { return }
        try? await executor.run { [link] in link.cancel() }
    }

    /// A code that was never readable leaves the user on the scan screen,
    /// because scanning again is the fix. Everything else ends the attempt.
    private func phaseAfterScanFailure(_ raised: LinkingError) -> Phase {
        switch raised {
        case .InvalidQrPayload, .InvalidBase64, .InvalidLength: .idle
        case .SessionExpired: .expired
        default: .failed
        }
    }

    private func startPolling() {
        pollTask?.cancel()
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let wait = await self?.pollTick() else { return }
                do { try await Task.sleep(for: wait) } catch { return }
            }
        }
    }

    func pollTick() async -> Duration? {
        guard phase == .confirming else { return nil }
        let attempt = submission
        let answer: LinkingPoll
        do { answer = try await link.pollOnce() } catch {
            await revocationWatch?.observeLinkFailure(error)
            guard !Task.isCancelled, phase == .confirming, submission == attempt else { return nil }
            if let raised = error as? LinkingError { return waitAfter(raised) }
            record(error, phase: .failed)
            return nil
        }
        guard !Task.isCancelled, phase == .confirming, submission == attempt else { return nil }
        do {
            let rows: [VaultSummary]
            switch answer {
            case .awaitingApproval: return Self.pollInterval
            case let .linked(vaults): rows = vaults
            case let .recoveryReady(sessionId, vaults):
                phase = .finalizing
                try await link.finalizeRecovery(sessionId: sessionId)
                rows = vaults
            }
            guard let key = try secureStore.get(key: .masterKey) else { throw RecoveryError.VerifierMismatch }
            keyConfirmation.markConfirmed(keyVerifier: try accountKeyVerifier(masterKey: key))
            vaults = rows
            isLinked = true
            phase = .linked
            Log.auth.notice("vault unlocked by device linking", .count(rows.count))
        } catch {
            await revocationWatch?.observeLinkFailure(error)
            guard !Task.isCancelled, submission == attempt else { return nil }
            if phase == .finalizing { onRecoveryFailure?() }
            record(error, phase: .failed)
        }
        return nil
    }

    /// Rate limits and transport failures leave the core session pending.
    /// Keep polling so an invisible session cannot block the next scan.
    private func waitAfter(_ raised: LinkingError) -> Duration? {
        let wait: Duration
        switch raised {
        case let .PollBudgetExhausted(retryInMs): wait = .milliseconds(retryInMs)
        case .Api(.RateLimited), .Api(.Transport): wait = Self.pollInterval
        case .SessionExpired: record(raised, phase: .expired); return nil
        default: record(raised, phase: .failed); return nil
        }
        Log.auth.notice("device linking poll deferred", .code(ErrorMapping.userFacing(raised).code))
        return wait
    }

    // MARK: - Ending

    /// The abandonment path, and the only one there is.
    ///
    /// It stops the timer and calls the blocking `cancel()`, which zeroes the
    /// shared secret's three subkeys. It does **not** claim to stop a call in
    /// flight: `rust_future_cancel` appears zero times in the bindings, so a
    /// `pollOnce` already suspended runs to completion and its answer lands on
    /// a session this has already cleared.
    @discardableResult
    func stop() -> Task<Void, Never> {
        guard phase != .finalizing else { return Task {} }
        submission += 1
        pollTask?.cancel()
        pollTask = nil
        sasCode = nil
        expiresAt = nil
        phase = .idle
        Log.auth.notice("device linking abandoned")
        return Task { [executor, link] in
            do { try await executor.run { link.cancel() } }
            catch { Log.auth.error("could not cancel linking", .code(ErrorMapping.userFacing(error).code)) }
        }
    }

    /// Back to a scannable state after a refusal or an expiry, with the reason
    /// cleared. The session, if any, is dropped rather than left pending.
    func startOver() async {
        error = nil
        await stop().value
    }

    private func record(_ raised: any Error, phase next: Phase) {
        let mapped = ErrorMapping.userFacing(raised)
        Log.auth.error("device linking failed", .code(mapped.code))
        error = mapped.isUserVisible ? mapped : nil
        phase = next
    }
}
