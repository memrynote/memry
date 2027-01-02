import Foundation
import MemryCore
import Synchronization
import Testing

@testable import Memry

// T147, the half that needs no core. `SignInWiringTests.swift` is the other
// half: the real `Keychain` and the real `URLSessionTransport` behind a real
// `AuthSession`.
//
// **Why the assertions are shaped the way they are.** `error != nil` passes
// under almost every bug a sign-in screen can have — a wrong mapping, a wrong
// state, a collapsed pair of variants, the whole rate-limit budget deleted. So
// each test below names **which** state the machine reports and **which**
// literal sentence a specific error produced. The literals are written out
// rather than compared against `ErrorMapping.userFacing(...)`: comparing two
// mapped values is how a collapse stays green, because both sides move
// together (phase 4's second weak assertion).

@MainActor
private func makeModel(
    from state: AuthState,
    _ replies: [AuthReply],
    google: GoogleSignInFlow? = nil,
    confirmation: AccountKeyConfirmationStore = AccountKeyConfirmationStore(defaults: UserDefaults(suiteName: UUID().uuidString)!)
) -> (SignInViewModel, FakeAuthSession) {
    let session = FakeAuthSession(from: state, replies: replies)
    // A private executor, so a test never shares a backlog with another.
    let model = SignInViewModel(
        session: session,
        executor: CoreExecutor(label: "t147.tests"),
        state: state,
        google: google,
        keyConfirmation: confirmation
    )
    return (model, session)
}

// MARK: - Which server this build talks to

@Suite("T147 sync environment")
struct SyncEnvironmentTests {
    @Test("a debug build with nothing configured is staging")
    func debugDefaultsToStaging() {
        #expect(
            SyncEnvironmentResolver.resolve(configuredName: nil, launchArguments: [], isDebugBuild: true)
                == .resolved(.staging)
        )
    }

    /// The failure this rule exists for: a Memry worktree missing its env file
    /// has silently resolved to `http://localhost:8787` and looked like it
    /// worked. An unconfigured build says so instead.
    @Test("an unconfigured release build is a fault and never localhost")
    func releaseWithoutConfigurationIsAFault() {
        let choice = SyncEnvironmentResolver.resolve(
            configuredName: nil, launchArguments: [], isDebugBuild: false
        )
        #expect(choice == .misconfigured(.notConfigured))
        #expect(choice != .resolved(.local))
        #expect(choice != .resolved(.production))
    }

    @Test("production is unreachable from a debug build and from a launch argument")
    func productionIsNotReachableByAccident() {
        #expect(
            SyncEnvironmentResolver.resolve(configuredName: "production", launchArguments: [], isDebugBuild: true)
                == .misconfigured(.productionNotSelectable)
        )
        #expect(
            SyncEnvironmentResolver.resolve(
                configuredName: nil,
                launchArguments: ["--sync-environment=production"],
                isDebugBuild: false
            ) == .misconfigured(.productionNotSelectable)
        )
        // The one door it has, so the rule above is a refusal rather than the
        // environment being unreachable at all.
        #expect(
            SyncEnvironmentResolver.resolve(configuredName: "production", launchArguments: [], isDebugBuild: false)
                == .resolved(.production)
        )
    }

    @Test("a name that matches nothing is refused rather than defaulted through")
    func unrecognisedNamesAreRefused() {
        #expect(
            SyncEnvironmentResolver.resolve(configuredName: "stagin", launchArguments: [], isDebugBuild: true)
                == .misconfigured(.unrecognisedName)
        )
        #expect(
            SyncEnvironmentResolver.resolve(
                configuredName: nil, launchArguments: ["--sync-environment=prod"], isDebugBuild: true
            ) == .misconfigured(.unrecognisedName)
        )
    }

    @Test("local is reachable only by an explicit argument")
    func localNeedsAskingFor() {
        #expect(
            SyncEnvironmentResolver.resolve(
                configuredName: nil, launchArguments: ["--sync-environment=local"], isDebugBuild: true
            ) == .resolved(.local)
        )
    }

    @Test("the three base URLs are the three deployments, spelled out")
    func baseURLs() {
        #expect(SyncEnvironment.staging.baseURL == "https://sync-staging.memrynote.com")
        #expect(SyncEnvironment.production.baseURL == "https://sync.memrynote.com")
        #expect(SyncEnvironment.local.baseURL == "http://127.0.0.1:8787")
    }

    @Test("every fault says what failed, that nothing was contacted, and offers no retry")
    func faultCopy() {
        for fault in [
            SyncEnvironmentFault.unrecognisedName,
            .productionNotSelectable,
            .notConfigured
        ] {
            let shown = fault.userFacing
            #expect(!shown.title.isEmpty)
            #expect(shown.guidance?.contains("has not contacted anything") == true)
            #expect(shown.recourse == .blocked)
            #expect(shown.isUserVisible)
        }
    }
}

// MARK: - What each reported state shows

@Suite("T147 sign-in steps")
struct SignInStepTests {
    static let everyState: [AuthState] = [
        .signedOut, .awaitingOtp(email: "someone@example.com"),
        .awaitingProviderToken(provider: "google"), .setupPending, .setupExpired,
        .registered, .refreshing, .sessionExpired, .revoked
    ]

    @Test("all nine states render, and no two share a title")
    func nineDistinctSteps() {
        let titles = Set(Self.everyState.map { SignInStep($0).title })
        // The failure this catches is a copy-paste collapse, where two states
        // render the same sentence and the screen silently lies about one.
        #expect(titles.count == 9)
        for state in Self.everyState {
            let step = SignInStep(state)
            #expect(!step.title.isEmpty)
            #expect(!step.detail.isEmpty)
        }
    }

    @Test("the code step names the address the core reported")
    func codeStepNamesTheAddress() {
        let step = SignInStep(.awaitingOtp(email: "kaan@example.com"))
        #expect(step.field == .code)
        #expect(step.detail.contains("kaan@example.com"))
        #expect(step.primary == .verify)
        #expect(step.secondary == .resend)
    }

    @Test("only the states with an edge out of them offer an action")
    func actionsMatchTheEdges() {
        #expect(SignInStep(.signedOut).primary == .sendCode)
        // T165. Google is offered beside the email code, not above it.
        #expect(SignInStep(.signedOut).secondary == .signInWithGoogle)
        #expect(SignInStep(.setupPending).primary == .registerDevice)
        #expect(SignInStep(.setupExpired).primary == .renewSetup)
        #expect(SignInStep(.sessionExpired).primary == .sendCode)
        #expect(SignInStep(.sessionExpired).secondary == .signInWithGoogle)
        #expect(SignInStep(.revoked).primary == .startOver)
        // Nothing this screen can do: registration finished, or the core is
        // refreshing on its own.
        #expect(SignInStep(.registered).primary == nil)
        #expect(SignInStep(.refreshing).primary == nil)
        // T165. This one **used to** be `nil`, and that was the bug: §C.1
        // draws `AwaitingProviderToken -> SignedOut` for a cancelled sheet,
        // and until `abandon_provider_sign_in` was exported nothing could take
        // it, so a user who closed the consent screen had no action at all.
        #expect(SignInStep(.awaitingProviderToken(provider: "google")).primary == .abandonProviderSignIn)
    }

    /// Spec-defect 94: there is no iOS support or feedback channel and none is
    /// invented, so no copy on this screen may send a user to one.
    @Test("no copy promises a place to report a problem")
    func noSupportChannelIsInvented() {
        var sentences = Self.everyState.flatMap { [SignInStep($0).title, SignInStep($0).detail] }
        sentences += [SignInErrors.codeNotSixDigits.text, SignInErrors.codeRequestsSpent.text]
        for sentence in sentences {
            for banned in ["report", "support", "contact us", "get in touch"] {
                #expect(sentence.range(of: banned, options: .caseInsensitive) == nil)
            }
        }
    }
}

// MARK: - Driving the machine

@Suite("T147 sign-in view model")
@MainActor
struct SignInViewModelTests {
    /// The core moves the state on the way out of a failure, so the view has to
    /// re-read it. The two states below disagree on purpose — a real core would
    /// never return one thing and report another — which is what makes this
    /// fail if the view model trusts a returned value instead of re-reading.
    @Test("the state shown is the one the core reports, not the one a call returned")
    func stateIsReadBackNotAssumed() async {
        let (model, session) = makeModel(from: .signedOut, [
            .ok(.awaitingOtp(email: "kaan@example.com"), returning: .registered)
        ])
        model.email = "kaan@example.com"
        await model.run(.sendCode)

        #expect(model.state == .awaitingOtp(email: "kaan@example.com"))
        #expect(session.calls.contains(.state))
        #expect(model.step.field == .code)
    }

    @Test("a rate-limited send renders the mapped sentence and never the server's message")
    func rateLimitCopy() async {
        let serverMessage = "Too many OTP requests for this email"
        let (model, _) = makeModel(from: .signedOut, [
            // The core applies `SignInFailed` before returning, which is why
            // the state it leaves behind is `SignedOut`.
            .fails(ApiError.RateLimited(retryAfterS: 30, message: serverMessage), leaving: .signedOut)
        ])
        model.email = "kaan@example.com"
        await model.run(.sendCode)

        #expect(model.state == .signedOut)
        #expect(model.error?.code == ErrorCode("api.rateLimited"))
        #expect(model.error?.title == "Memry is being asked to slow down.")
        // Constitution II: no raw error object, no server string, and no
        // `retryAfterS` rendered as a duration the user cannot use.
        #expect(model.error?.text.contains(serverMessage) == false)
        #expect(model.error?.text.contains("30") == false)
    }

    @Test("a code that is not six digits never reaches the core")
    func shortCodeIsRefusedLocally() async {
        let (model, session) = makeModel(from: .awaitingOtp(email: "kaan@example.com"), [])
        model.code = "12345"
        await model.run(.verify)

        #expect(session.calls.isEmpty)
        #expect(model.error?.code == ErrorCode("signIn.codeNotSixDigits"))
        #expect(model.error?.title == "A Memry code is six digits.")
        // The field keeps what the user typed: an unreadable input must never
        // be silently emptied into something that reads as "nothing wrong".
        #expect(model.code == "12345")
    }

    /// Research R14: paste is the mechanism, autofill is a bonus. An email
    /// client's whole sentence pastes and works.
    @Test("a pasted sentence yields the six digits")
    func pasteIsTheMechanism() async {
        let (model, session) = makeModel(from: .awaitingOtp(email: "kaan@example.com"), [
            .ok(.setupPending), .ok(.registered)
        ])
        model.code = "Your Memry code is 123 456"
        await model.run(.verify)

        #expect(session.calls.contains(.verifyEmailCode("123456")))
        #expect(model.state == .registered)
    }

    /// Chapter 02 §2.11: three per address per ten minutes, and the request
    /// past the cap is the one that sits on the core's retry ladder.
    @Test("the screen stops at three codes for one address")
    func codeBudgetIsThree() async {
        let (model, session) = makeModel(from: .signedOut, [
            .ok(.awaitingOtp(email: "kaan@example.com")),
            .ok(.awaitingOtp(email: "kaan@example.com")),
            .ok(.awaitingOtp(email: "kaan@example.com"))
        ])
        model.email = "kaan@example.com"
        await model.run(.sendCode)
        await model.run(.resend)
        await model.run(.resend)
        await model.run(.resend)

        let sends = session.calls.filter {
            $0 == .resendEmailCode || $0 == .requestEmailCode("kaan@example.com")
        }
        #expect(sends.count == 3)
        #expect(model.codeRequestsUsed == 3)
        #expect(model.error?.code == ErrorCode("signIn.codeRequestsSpent"))
        #expect(model.error?.recourse == .retryLater)
    }

    @Test("a different address starts a new budget")
    func budgetIsPerAddress() async {
        let (model, session) = makeModel(from: .signedOut, [
            .fails(ApiError.Status(status: 400, code: "VALIDATION_ERROR", message: "no"), leaving: .signedOut),
            .fails(ApiError.Status(status: 400, code: "VALIDATION_ERROR", message: "no"), leaving: .signedOut),
            .fails(ApiError.Status(status: 400, code: "VALIDATION_ERROR", message: "no"), leaving: .signedOut),
            .ok(.awaitingOtp(email: "second@example.com"))
        ])
        model.email = "first@example.com"
        for _ in 0..<3 { await model.run(.sendCode) }
        model.email = "second@example.com"
        await model.run(.sendCode)

        #expect(session.calls.contains(.requestEmailCode("second@example.com")))
        #expect(model.codeRequestsUsed == 1)
    }

    @Test("a verified code registers the device without asking again")
    func verifyChainsIntoRegistration() async {
        let (model, session) = makeModel(from: .awaitingOtp(email: "kaan@example.com"), [
            .ok(.setupPending), .ok(.registered)
        ])
        model.code = "123456"
        await model.run(.verify)

        let edges = session.calls.filter { $0 != .state }
        #expect(edges == [.verifyEmailCode("123456"), .registerDevice])
        #expect(model.state == .registered)
        #expect(model.error == nil)
    }

    @Test("a failed registration leaves the step offering it again")
    func registrationCanBeRetried() async {
        let confirmation = AccountKeyConfirmationStore(defaults: UserDefaults(suiteName: UUID().uuidString)!)
        confirmation.markConfirmed()
        let (model, _) = makeModel(from: .awaitingOtp(email: "kaan@example.com"), [
            .ok(.setupPending),
            .fails(AuthError.NoSetupToken, leaving: .setupPending),
            .ok(.registered)
        ], confirmation: confirmation)
        model.code = "123456"
        await model.run(.verify)

        #expect(model.state == .setupPending)
        #expect(model.step.primary == .registerDevice)
        #expect(model.error?.title == "Memry could not finish setting up this \(ThisDevice.noun).")
        #expect(confirmation.isConfirmed)

        await model.run(.registerDevice)
        #expect(model.state == .registered)
        #expect(!confirmation.isConfirmed)
        #expect(confirmation.verificationFallback(for: Data(repeating: 1, count: 32), email: nil) == .verificationRequired)
    }

    /// #2940: the core keeps `AwaitingOtp` on a 429, so the code screen, the
    /// code, and the wait all stay where the user can act on them.
    @Test("a rate-limited verify keeps the code screen, the code, and the wait")
    func rateLimitedVerifyKeepsTheCode() async {
        let (model, _) = makeModel(from: .awaitingOtp(email: "kaan@example.com"), [
            .fails(ApiError.RateLimited(retryAfterS: 600, message: "slow"), leaving: .awaitingOtp(email: "kaan@example.com"))
        ])
        model.code = "123456"
        await model.run(.verify)

        #expect(model.step.field == .code)
        #expect(model.code == "123456")
        #expect(model.error?.code == ErrorCode("api.rateLimited"))
        #expect(model.error?.recourse == .retryLater)
    }

    @Test("a rejected code is cleared from the field and the code screen stays for the next one")
    func rejectedCodeIsCleared() async {
        let (model, _) = makeModel(from: .awaitingOtp(email: "kaan@example.com"), [
            .fails(ApiError.Status(status: 400, code: "VALIDATION_ERROR", message: "bad"), leaving: .awaitingOtp(email: "kaan@example.com"))
        ])
        model.code = "123456"
        await model.run(.verify)

        #expect(model.code.isEmpty)
        #expect(model.state == .awaitingOtp(email: "kaan@example.com"))
        #expect(model.step.field == .code)
        // A 4xx the client has no policy for must not read as transient.
        #expect(model.error?.recourse == .blocked)
        #expect(model.error?.title == "The Memry server refused that request.")
    }

    @Test("a verify that ended the attempt clears the code and returns to the email")
    func endedAttemptClearsTheCode() async {
        let (model, _) = makeModel(from: .awaitingOtp(email: "kaan@example.com"), [
            .fails(ApiError.Status(status: 500, code: "INTERNAL", message: "bad"), leaving: .signedOut)
        ])
        model.code = "123456"
        await model.run(.verify)

        #expect(model.code.isEmpty)
        #expect(model.state == .signedOut)
        #expect(model.step.field == .email)
    }

    /// `DESIGN.md`: silent means not alerted, never not known.
    @Test("a swallowed failure alerts nobody and still moves the state on")
    func swallowedFailureIsNotShown() async {
        let (model, session) = makeModel(from: .signedOut, [
            .fails(TransportError.Cancelled, leaving: .signedOut)
        ])
        model.email = "kaan@example.com"
        await model.run(.sendCode)

        #expect(model.error == nil)
        #expect(session.calls.contains(.state))
    }

    @Test("an error with no mapping is loud and carries an identifying code")
    func unmappedErrorRendersItsCode() async {
        let (model, _) = makeModel(from: .signedOut, [.fails(MysteryFailure(), leaving: .signedOut)])
        model.email = "kaan@example.com"
        await model.run(.sendCode)

        #expect(model.error?.code == ErrorMapping.unrecognised.code)
        #expect(model.visibleErrorCode == "shell.unrecognised")

        // And only that one: every mapped error keeps its code in the log.
        let (mapped, _) = makeModel(from: .signedOut, [
            .fails(TransportError.Offline, leaving: .signedOut)
        ])
        mapped.email = "kaan@example.com"
        await mapped.run(.sendCode)
        #expect(mapped.error?.title == "You are offline.")
        #expect(mapped.visibleErrorCode == nil)
    }

    @Test("only a revoked device starts over by signing out")
    func revokedSessionStartsOver() async {
        let (model, session) = makeModel(from: .revoked, [.ok(.signedOut)])
        #expect(model.step.primary == .startOver)
        await model.run(.startOver)

        #expect(session.calls.contains(.signOut))
        #expect(model.state == .signedOut)
    }

    @Test("a send with an empty address enters neither the core nor the budget")
    func emptyAddressDoesNothing() async {
        let (model, session) = makeModel(from: .signedOut, [])
        model.email = "   "
        #expect(!model.isEnabled(.sendCode))
        await model.run(.sendCode)

        #expect(session.calls.isEmpty)
        #expect(model.codeRequestsUsed == 0)
        #expect(model.error == nil)
    }
}
