import AVFoundation
import Foundation
import MemryCore
import Synchronization
import SwiftUI
import Testing
import UIKit

@testable import Memry

// T153/T154. The linking flow's behaviour, behind substituted platforms.
//
// **What this file does not prove.** Every dependency here is a fake, so
// nothing below can tell "wired to the core" from "wired to something that
// behaves like it". That is `DeviceLinkWiringTests.swift`'s job and it is
// written to fail against a fake that works. These are the state machine, the
// cadence, and the four refusals that must never collapse into each other.
//
// **The camera does not exist on a simulator**, so every camera path here runs
// through a substituted `CodeCapture`. A simulator run evidences the shell's
// decisions about permission and cancellation; it evidences nothing about
// `AVCaptureMetadataOutput`, which is T161/T162's device run.

// MARK: - The core, replaced

/// A `DeviceLink` that answers from a script and counts what it was asked.
///
/// A poll answers the script's next entry, and the last entry again for every
/// poll after it, as a server stays in its state until something changes it.
/// The model's own timer polls this link from the moment a scan is accepted, and
/// a test that calls `pollTick()` by hand polls it at the same time. Which of
/// the two receives a one-shot answer is a race the runner's load decides, so
/// the answer has to hold for both.
private final class ScriptedDeviceLink: DeviceLinkProtocol, @unchecked Sendable {
    struct Scanned: Sendable { let payload: String }

    let scans = Mutex<[Scanned]>([])
    let cancels = Mutex<Int>(0)
    private let scanAnswer: @Sendable () throws -> LinkingScan
    private let store: MemoryStore?
    var beforeFinalize: (@Sendable (String) async -> Void)?
    var beforePoll: (@Sendable () async -> Void)?
    private let pollAnswers: Mutex<[Result<LinkingPoll, LinkingError>]>

    init(
        scan: @escaping @Sendable () throws -> LinkingScan = {
            LinkingScan(sessionId: "session", sasCode: "246801", expiresAt: 4_102_444_800)
        },
        store: MemoryStore? = nil,
        polls: [Result<LinkingPoll, LinkingError>] = [.success(.awaitingApproval)]
    ) {
        self.store = store
        scanAnswer = scan
        pollAnswers = Mutex(polls)
    }

    func scan(qrPayload: String) async throws -> LinkingScan {
        scans.withLock { $0.append(Scanned(payload: qrPayload)) }
        return try scanAnswer()
    }

    func finalizeRecovery(sessionId: String) async throws {
        await beforeFinalize?(sessionId)
        try store?.set(key: .masterKey, value: Data(repeating: 7, count: 32))
    }

    func pollOnce() async throws -> LinkingPoll {
        await beforePoll?()
        let next = pollAnswers.withLock { answers -> Result<LinkingPoll, LinkingError> in
            answers.count > 1 ? answers.removeFirst() : (answers.first ?? .success(.awaitingApproval))
        }
        let result = try next.get()
        if case .linked = result {
            try store?.set(key: .masterKey, value: Data(repeating: 7, count: 32))
        }
        return result
    }

    func cancel() { cancels.withLock { $0 += 1 } }

    func isPending() -> Bool { true }
}

/// A `DeviceLink` whose scan answers only once the test releases it: the
/// server that never replies, as the user saw on "Checking that code".
private final class StalledDeviceLink: DeviceLinkProtocol, @unchecked Sendable {
    private let gate = Mutex<(released: Bool, waiting: CheckedContinuation<Void, Never>?)>((false, nil))
    let cancels = Mutex<Int>(0)

    func scan(qrPayload: String) async throws -> LinkingScan {
        await withCheckedContinuation { continuation in
            let resumeNow = gate.withLock { state -> Bool in
                if state.released { return true }
                state.waiting = continuation
                return false
            }
            if resumeNow { continuation.resume() }
        }
        return LinkingScan(sessionId: "late", sasCode: "135790", expiresAt: 4_102_444_800)
    }

    func release() {
        let waiting = gate.withLock { state -> CheckedContinuation<Void, Never>? in
            state.released = true
            defer { state.waiting = nil }
            return state.waiting
        }
        waiting?.resume()
    }

    func finalizeRecovery(sessionId _: String) async throws { throw UnscriptedSettingsCall() }
    func pollOnce() async throws -> LinkingPoll { .awaitingApproval }
    func cancel() { cancels.withLock { $0 += 1 } }
    func isPending() -> Bool { true }
}

/// A `CodeCapture` that never touches a camera.
private final class ScriptedCapture: CodeCapture, @unchecked Sendable {
    let scanCount = Mutex<Int>(0)
    let cancels = Mutex<Int>(0)
    var beforePermission: (@Sendable () async -> Void)?
    private let granted: CapturePermission
    private let payload: Result<String, CaptureError>

    init(granted: CapturePermission = .granted, payload: Result<String, CaptureError> = .success("scanned-payload")) {
        self.granted = granted
        self.payload = payload
    }

    func permission() async -> CapturePermission { granted }
    func requestPermission() async -> CapturePermission {
        await beforePermission?()
        return granted
    }

    func scan() async throws -> String {
        scanCount.withLock { $0 += 1 }
        return try payload.get()
    }

    func cancel() { cancels.withLock { $0 += 1 } }
}

/// An in-memory `SecureStore`. Correct, and therefore useless for the wiring
/// question — see the file comment.
private final class MemoryStore: SecureStore, @unchecked Sendable {
    private let entries = Mutex<[String: Data]>([:])

    init(masterKey: Data? = nil) {
        if let masterKey { entries.withLock { $0["master-key"] = masterKey } }
    }

    func get(key: SecureStoreKey) throws -> Data? { entries.withLock { $0[name(key)] } }
    func set(key: SecureStoreKey, value: Data) throws { entries.withLock { $0[name(key)] = value } }
    func delete(key: SecureStoreKey) throws { entries.withLock { $0[name(key)] = nil } }
    func clear() throws { entries.withLock { $0 = [:] } }

    private func name(_ key: SecureStoreKey) -> String {
        switch key {
        case .masterKey: "master-key"
        case .deviceSigningKey: "device-signing-key"
        case .accessToken: "access-token"
        case .refreshToken: "refresh-token"
        case .setupToken: "setup-token"
        case .pendingRecovery: "pending-recovery"
        }
    }
}

@MainActor
private func makeModel(
    link: ScriptedDeviceLink = ScriptedDeviceLink(),
    capture: any CodeCapture = ScriptedCapture(),
    store: MemoryStore = MemoryStore(),
    keyConfirmation: AccountKeyConfirmationStore = AccountKeyConfirmationStore(
        // swiftlint:disable:next force_unwrapping
        defaults: UserDefaults(suiteName: "link-default-\(UUID().uuidString)")!
    ),
    now: @escaping @Sendable () -> Date = { Date(timeIntervalSince1970: 4_102_444_500) }
) -> DeviceLinkingViewModel {
    DeviceLinkingViewModel(
        link: link,
        capture: capture,
        secureStore: store,
        executor: CoreExecutor(label: "t153-tests"),
        keyConfirmation: keyConfirmation,
        now: now
    )
}

@Suite("device linking", .serialized)
struct DeviceLinkingTests {
    // MARK: - T154, the code itself

    /// The SAS is compared across two screens by ear as often as by eye, and
    /// VoiceOver reads `246801` as "two hundred forty-six thousand eight
    /// hundred one", which cannot be checked against anything.
    @Test("the verification code is spelled out one digit at a time")
    func theCodeIsSpelledOut() {
        #expect(VerificationCode.spokenLabel("246801") == "Verification code 2, 4, 6, 8, 0, 1")
    }

    /// §3.4's window is the server's, so the screen renders the server's
    /// `expiresAt` and never a hardcoded 300.
    @Test("the window is read from the server's expiresAt, in whole minutes")
    @MainActor
    func theWindowComesFromTheServer() async {
        let link = ScriptedDeviceLink(scan: {
            LinkingScan(sessionId: "s", sasCode: "111111", expiresAt: 1_000_300)
        })
        let model = makeModel(link: link, now: { Date(timeIntervalSince1970: 1_000_100) })
        model.typedPayload = "payload"
        await model.submitTypedPayload()

        #expect(model.expiresAt == 1_000_300)
        #expect(model.minutesRemaining == 4)
        #expect(SASConfirmView.windowText(minutes: 4) == "This code expires in about 4 minutes.")
        #expect(SASConfirmView.windowText(minutes: 1) == "This code expires in about a minute.")
        // Closed, but no poll has said so yet: never "0 minutes".
        #expect(SASConfirmView.windowText(minutes: nil) == "This code is about to expire.")
    }

    // MARK: - The poll, and §3.4's budget

    @Test("revocation during scan or verification ends the session before presenting failure", arguments: [true, false])
    @MainActor
    func verifierRevocation(duringScan: Bool) async throws {
        let revoked = LinkingError.Api(source: .DeviceRevoked(message: "phone"))
        let link = duringScan
            ? ScriptedDeviceLink(scan: { throw revoked })
            : ScriptedDeviceLink(polls: [.failure(revoked)])
        let model = makeModel(link: link)
        let wiped = Mutex(false)
        model.revocationWatch = RevocationWatch(session: FakeAuthSession(from: .registered), onSessionExpired: {}) {
            wiped.withLock { $0 = true }
            return true
        }
        model.typedPayload = "payload"
        await model.submitTypedPayload()
        try await wait { model.phase == .failed }
        #expect(model.phase == .failed)
        #expect(wiped.withLock { $0 })
        #expect(!model.isLinked)
    }

    /// Desktop polls every 3 s, which is 20 requests per 60 s against a cap of
    /// 30. The cadence is asserted as the value the loop waits, not measured.
    @Test("an unapproved poll waits three seconds, which is inside §3.4's budget")
    @MainActor
    func theCadenceStaysInsideTheBudget() async {
        let model = makeModel()
        model.typedPayload = "payload"
        await model.submitTypedPayload()

        #expect(await model.pollTick() == .seconds(3))
        // 20 requests in the 60 s window §3.4 counts over, against its 30.
        #expect(60 / 3 <= 30)
    }

    /// The core refuses **before** it spends a request and says how long to
    /// wait. Honouring that number is the whole point: polling harder is what
    /// turns a client-side refusal into a 429 that spends the session.
    @Test("a budget refusal waits exactly the retryInMs the core computed, and is not shown as a failure")
    @MainActor
    func theBudgetRefusalIsHonoured() async {
        let link = ScriptedDeviceLink(polls: [.failure(.PollBudgetExhausted(retryInMs: 4500))])
        let model = makeModel(link: link)
        model.typedPayload = "payload"
        await model.submitTypedPayload()

        #expect(await model.pollTick() == .milliseconds(4500))
        // Still polling, and nothing alarming on screen: this is not a failure
        // of the link.
        #expect(model.phase == .confirming)
        #expect(model.error == nil)
    }

    /// The core keeps its session through a rate limit and a dropped
    /// connection. A poll that ended there left that session pending behind a
    /// scan screen, and the core refused every later code as already scanned.
    @Test("a dropped connection or a rate limit keeps polling, and is not shown as a failure")
    @MainActor
    func aTransientPollFailureKeepsPolling() async {
        let link = ScriptedDeviceLink(polls: [
            .failure(.Api(source: .Transport(source: .Offline))),
            .failure(.Api(source: .RateLimited(retryAfterS: 2, message: "")))
        ])
        let model = makeModel(link: link)
        model.typedPayload = "payload"
        await model.submitTypedPayload()

        #expect(await model.pollTick() == .seconds(3))
        #expect(await model.pollTick() == .seconds(3))
        #expect(model.phase == .confirming)
        #expect(model.error == nil)
    }

    @Test("an approval ends the poll, marks key confirmation, and hands the vault list on")
    @MainActor
    func anApprovalEndsTheFlow() async throws {
        let vault = VaultSummary(id: "v1", name: "Work")
        let store = MemoryStore()
        let link = ScriptedDeviceLink(store: store, polls: [.success(.linked(vaults: [vault]))])
        let confirmation = AccountKeyConfirmationStore(
            defaults: try #require(UserDefaults(suiteName: "link-confirm-\(UUID().uuidString)"))
        )
        let model = makeModel(link: link, store: store, keyConfirmation: confirmation)
        model.typedPayload = "payload"
        await model.submitTypedPayload()

        #expect(await model.pollTick() == nil)
        #expect(model.phase == .linked)
        #expect(model.isLinked)
        #expect(confirmation.isConfirmed)
        #expect(model.vaults.map(\.id) == ["v1"])
    }

    // MARK: - Four refusals, four renderings

    /// The rule the whole flow turns on: a malformed code, a wrong-length
    /// secret, a closed window and a peer that did not hold the shared secret
    /// are four facts about four next actions.
    @Test("a malformed code, a wrong size, an expiry and a refused link are four different screens")
    @MainActor
    func fourRefusalsStayApart() async {
        let malformed = await refusal(.InvalidQrPayload(what: "sessionId"))
        let wrongSize = await refusal(.InvalidLength(what: "linkingSecret", expected: 32, actual: 16))
        let expired = await refusal(.SessionExpired)
        let refused = await refusal(.ConfirmMacInvalid)

        #expect(malformed.code == "linking.invalidQrPayload")
        #expect(wrongSize.code == "linking.invalidLength")
        #expect(expired.code == "linking.sessionExpired")
        #expect(refused.code == "linking.confirmMacInvalid")
        #expect(Set([malformed.code, wrongSize.code, expired.code, refused.code]).count == 4)
        // And the phases differ too: a code that can be scanned again leaves
        // the user on the scanner; the other two do not.
        #expect(malformed.phase == .idle)
        #expect(wrongSize.phase == .idle)
        #expect(expired.phase == .expired)
        #expect(refused.phase == .failed)
        // A permanent refusal is never described as a retry of the same code.
        #expect(refused.recourse == .blocked)
    }

    /// #6319: every server refusal on `scan` names what happened and what to
    /// do next, instead of the generic "the server refused that request".
    @Test("each server refusal of a scan has its own sentence")
    @MainActor
    func serverRefusalsAreSpecific() async {
        func server(_ status: UInt16, _ code: String) async -> Refusal {
            await refusal(.Api(source: .Status(status: status, code: code, message: "")))
        }
        let mismatch = await server(403, "LINKING_ACCOUNT_MISMATCH")
        let expired = await server(410, "LINKING_SESSION_EXPIRED")
        let wrongCode = await server(403, "LINKING_SECRET_INVALID")
        let taken = await server(409, "LINKING_CONCURRENT_ATTEMPT")
        let used = await server(409, "LINKING_INVALID_TRANSITION")
        let gone = await server(404, "LINKING_SESSION_NOT_FOUND")

        #expect(mismatch.code == "linking.accountMismatch")
        #expect(expired.code == "linking.sessionExpired")
        #expect(wrongCode.code == "linking.scanMacInvalid")
        #expect(taken.code == "linking.codeTaken")
        #expect(used.code == "linking.codeInactive")
        #expect(gone.code == "linking.codeInactive")
        // Signing in again is the fix, so a new code alone is not offered.
        #expect(mismatch.recourse == .blocked)
        #expect(ErrorMapping.userFacing(LinkingError.Api(source: .Status(status: 403, code: "LINKING_ACCOUNT_MISMATCH", message: "")))
            .title.contains("different Memry account"))
    }

    /// An expiry reported by the poll rather than by the scan: still its own
    /// state, and still not a failure of the user's eyesight.
    @Test("a session that expires while waiting reaches its own state", .timeLimit(.minutes(1)))
    @MainActor
    func anExpiryWhileWaitingIsItsOwnState() async throws {
        let link = ScriptedDeviceLink(polls: [.failure(.SessionExpired)])
        let timerStarted = AsyncGate()
        let overlap = AsyncGate()
        let releaseLatePoll = AsyncGate()
        let calls = Mutex(0)
        link.beforePoll = {
            let number = calls.withLock { count in
                count += 1
                return count
            }
            if number == 1 {
                timerStarted.open()
                await overlap.wait()
            } else {
                overlap.open()
                await releaseLatePoll.wait()
            }
        }
        let model = makeModel(link: link)
        model.typedPayload = "payload"
        await model.submitTypedPayload()
        await timerStarted.wait()
        let latePoll = Task { await model.pollTick() }
        try await wait { model.phase != .confirming }
        #expect(model.phase == .expired)
        releaseLatePoll.open()
        let next = await latePoll.value
        #expect(next == nil)
        #expect(model.phase == .expired)
        #expect(model.error?.code == "linking.sessionExpired")
    }

    /// What one refused scan left on screen.
    struct Refusal {
        let code: ErrorCode
        let phase: DeviceLinkingViewModel.Phase
        let recourse: UserFacingError.Recourse
    }

    @MainActor
    private func refusal(_ raised: LinkingError) async -> Refusal {
        let link = ScriptedDeviceLink(scan: { throw raised })
        let model = makeModel(link: link)
        model.typedPayload = "payload"
        await model.submitTypedPayload()
        let error = model.error
        return Refusal(code: error?.code ?? "none", phase: model.phase, recourse: error?.recourse ?? .retry)
    }

    // MARK: - T154's edge case

    /// FR-020's edge: a scan by a device that is **already linked** must
    /// resolve to the existing registration rather than mint a duplicate. The
    /// core has no opinion here — `scan` refuses only a second *pending*
    /// session — so the shell is what must not start one.
    @Test("a phone that already holds the master key never scans and never calls the core")
    @MainActor
    func anAlreadyLinkedPhoneDoesNotLinkAgain() async {
        let link = ScriptedDeviceLink()
        let capture = ScriptedCapture()
        let store = MemoryStore(masterKey: Data(repeating: 7, count: 32))
        let model = makeModel(link: link, capture: capture, store: store)

        model.begin()
        #expect(model.phase == .alreadyLinked)

        // Every road in, refused at the same gate.
        model.typedPayload = "payload"
        await model.submitTypedPayload()
        await model.scanWithCamera()

        #expect(model.phase == .alreadyLinked)
        #expect(link.scans.withLock(\.count) == 0)
        #expect(capture.scanCount.withLock { $0 } == 0)
    }

    // MARK: - Abandonment

    /// An in-flight core call cannot be cancelled (spec-defect 108), so what a
    /// user gets is a stop that stops the *timer* and zeroes the subkeys.
    @Test("stopping cancels the session through the core and returns to the scanner")
    @MainActor
    func stoppingCancelsTheSession() async {
        let link = ScriptedDeviceLink()
        let model = makeModel(link: link)
        model.typedPayload = "payload"
        await model.submitTypedPayload()
        #expect(model.phase == .confirming)

        await model.stop().value

        #expect(link.cancels.withLock { $0 } == 1)
        #expect(model.phase == .idle)
        #expect(model.sasCode == nil)
        // And a poll after a stop makes no request at all.
        #expect(await model.pollTick() == nil)
    }

    @Test("Stop cannot abandon accepted recovery during reset cancellation", .timeLimit(.minutes(1)))
    @MainActor
    func stopDuringRecovery() async throws {
        let started = AsyncGate()
        let finish = AsyncGate()
        let store = MemoryStore()
        let link = ScriptedDeviceLink(store: store, polls: [.success(.recoveryReady(sessionId: "session", vaults: []))])
        link.beforeFinalize = { id in
            #expect(id == "session")
            started.open()
            await finish.wait()
        }
        let model = makeModel(link: link, store: store)
        model.typedPayload = "payload"
        await model.submitTypedPayload()
        await started.wait()
        await model.stop().value
        #expect(link.cancels.withLock { $0 } == 0)
        #expect(!model.isLinked)
        finish.open()
        try await wait { model.isLinked }
        #expect(model.phase == .linked)
    }

    @Test("a locked phone shows scheduled deletion before the user chooses how to unlock", .timeLimit(.minutes(1)))
    @MainActor
    func lockedResetNotice() async throws {
        let session = FakeAuthSession(from: .registered)
        session.scriptVaults(.success([]), reset: .scheduled(requestId: "pending", deleteAt: 4_102_444_800))
        let phrase = RecoveryPhraseUnlockTests.model(store: RecordingSecureStore())
        let link = makeModel()
        let screen = UnlockRouteView(phrase: phrase, session: session, link: link)
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        let host = UIHostingController(rootView: screen.environment(\.scenePhase, .active))
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        try await wait { host.presentedViewController != nil }
        #expect(host.presentedViewController != nil)
        #expect(!phrase.isUnlocked && !link.isLinked)
    }

    @Test("removing the QR screen while approval is pending abandons the session", .timeLimit(.minutes(1)))
    @MainActor
    func dismissedDuringApproval() async throws {
        let polling = AsyncGate()
        let answer = AsyncGate()
        let link = ScriptedDeviceLink()
        link.beforePoll = {
            polling.open()
            await answer.wait()
        }
        let model = makeModel(link: link)
        let host = UIHostingController(rootView: AnyView(QRLinkView(model: model, onUsePhrase: {})))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true; answer.open() }
        window.layoutIfNeeded()
        model.typedPayload = "payload"
        await model.submitTypedPayload()
        await polling.wait()
        host.view.layoutIfNeeded()
        #expect(model.phase == .confirming)
        #expect(link.cancels.withLock { $0 } == 0)
        host.rootView = AnyView(EmptyView())
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        try await wait { link.cancels.withLock { $0 } == 1 && model.phase == .idle }
        #expect(link.cancels.withLock { $0 } == 1)
        #expect(model.phase == .idle)
        #expect(model.sasCode == nil)
    }

    // MARK: - The camera, and the fallback that is not one

    @Test("leaving the QR screen during permission cannot start a scan", .timeLimit(.minutes(1)))
    @MainActor
    func dismissedDuringPermission() async {
        let requested = AsyncGate()
        let grant = AsyncGate()
        let capture = ScriptedCapture()
        capture.beforePermission = {
            requested.open()
            await grant.wait()
        }
        let link = ScriptedDeviceLink()
        let model = makeModel(link: link, capture: capture)
        let host = UIHostingController(rootView: AnyView(QRLinkView(model: model, onUsePhrase: {})))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        window.layoutIfNeeded()

        let scan = Task { await model.scanWithCamera() }
        await requested.wait()
        host.rootView = AnyView(EmptyView())
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        grant.open()
        await scan.value

        #expect(capture.scanCount.withLock { $0 } == 0)
        #expect(link.scans.withLock(\.count) == 0)
        #expect(model.phase == .idle)
        #expect(model.error == nil)
    }

    /// The seam's `scan()` never prompts, so the flow asks first. A camera
    /// that cannot be used must render as *why* — never as "no code found",
    /// which is the unparseable-reads-as-benign bug wearing a hat.
    @Test("a refused camera says which refusal it was, and never that no code was found")
    @MainActor
    func aRefusedCameraSaysWhy() async {
        let denied = ScriptedCapture(granted: .denied)
        let deniedModel = makeModel(capture: denied)
        await deniedModel.scanWithCamera()

        let restricted = ScriptedCapture(granted: .restricted)
        let restrictedModel = makeModel(capture: restricted)
        await restrictedModel.scanWithCamera()

        #expect(deniedModel.error?.code == "capture.notPermitted")
        #expect(restrictedModel.error?.code == "capture.restricted")
        // The two are not the same sentence: one can be granted in Settings
        // and one cannot.
        #expect(deniedModel.error?.guidance != restrictedModel.error?.guidance)
        // The camera was never touched.
        #expect(denied.scanCount.withLock { $0 } == 0)
        #expect(restricted.scanCount.withLock { $0 } == 0)
        // And the manual path is still open, which is the point of R13.
        deniedModel.typedPayload = "payload"
        #expect(deniedModel.canSubmitTypedPayload)
    }

    /// The manual path is the one CI and the simulator can take, so it must be
    /// the same call with the same bytes. Handed over **verbatim**: the core
    /// is the parser, and a shell that trimmed would be a second one.
    @Test("a typed payload reaches the core byte for byte")
    @MainActor
    func theTypedPayloadIsHandedOverVerbatim() async {
        let link = ScriptedDeviceLink()
        let model = makeModel(link: link)
        let payload = "  {\"sessionId\":\"s\"}\n"
        model.typedPayload = payload

        await model.submitTypedPayload()

        #expect(link.scans.withLock { $0.map(\.payload) } == [payload])
        // Cleared only on success, so a refusal leaves what the user pasted.
        #expect(model.typedPayload.isEmpty)
    }

    /// A decoded payload goes to the core unread — the seam's rule, and the
    /// reason the camera path and the typed path are the same call.
    @Test("a scanned payload is handed to the core unread")
    @MainActor
    func aScannedPayloadIsHandedOverUnread() async {
        let link = ScriptedDeviceLink()
        let capture = ScriptedCapture(payload: .success("not-json-at-all"))
        let model = makeModel(link: link, capture: capture)

        await model.scanWithCamera()

        #expect(link.scans.withLock { $0.map(\.payload) } == ["not-json-at-all"])
        #expect(model.phase == .confirming)
    }

    /// The user's own cancellation is silent copy: not alerted, still logged.
    @Test("cancelling a scan is not an error on screen")
    @MainActor
    func aCancelledScanIsSilent() async {
        let capture = ScriptedCapture(payload: .failure(.Cancelled))
        let model = makeModel(capture: capture)

        await model.scanWithCamera()

        #expect(model.error == nil)
        #expect(model.phase == .idle)
    }

    /// The scan call cannot be cancelled, so a server that never answers left
    /// the screen on "Checking that code" with no way out. The screen gives
    /// up, offers a retry, and drops the late answer's session.
    @Test("a scan with no answer gives the screen back, and its late answer is dropped", .timeLimit(.minutes(1)))
    @MainActor
    func aStalledScanGivesUp() async {
        let link = StalledDeviceLink()
        let model = DeviceLinkingViewModel(
            link: link,
            capture: ScriptedCapture(),
            secureStore: MemoryStore(),
            executor: CoreExecutor(label: "t153-stalled"),
            wait: { _ in }
        )
        model.typedPayload = "payload"
        let submitting = Task { await model.submitTypedPayload() }
        while model.phase != .idle || model.error == nil { await Task.yield() }

        #expect(model.error?.code == ErrorMapping.linkingNoAnswer.code)
        #expect(model.canSubmitTypedPayload)

        link.release()
        await submitting.value

        #expect(model.phase == .idle)
        #expect(model.sasCode == nil)
        #expect(link.cancels.withLock { $0 } == 1)
    }
}

extension KeyWindowSuites {
    @Suite("QR camera preview")
    @MainActor
    struct CameraViewfinderTests {
        @Test("the QR screen shows the scanner session only while scanning", .timeLimit(.minutes(1)))
        func cameraViewfinderTracksScan() async throws {
            let session = AVCaptureSession()
            let model = makeModel(capture: previewScanner(session: session))

            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            let screen = QRLinkView(model: model, onUsePhrase: {})
                .transaction { $0.disablesAnimations = true }
            let host = UIHostingController(rootView: screen)
            window.rootViewController = host
            window.makeKeyAndVisible()
            defer { window.isHidden = true }
            func viewfinder(_ view: UIView) -> AVCaptureVideoPreviewLayer? {
                if let layer = view.layer as? AVCaptureVideoPreviewLayer { return layer }
                return view.subviews.lazy.compactMap(viewfinder).first
            }

            let scan = Task { await model.scanWithCamera() }
            await waitUntil { viewfinder(window)?.bounds.isEmpty == false }
            let layer = viewfinder(window)
            #expect(layer?.session === session)
            #expect(layer?.bounds.isEmpty == false)

            model.stopScanning()
            await scan.value
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
            await waitUntil { viewfinder(window) == nil && layer?.session == nil }
            #expect(viewfinder(window) == nil)
            #expect(layer?.session == nil)
        }
    }
}
