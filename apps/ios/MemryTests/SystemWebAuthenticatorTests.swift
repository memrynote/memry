import AuthenticationServices
import Foundation
import Testing

@testable import Memry

/// A real `ASWebAuthenticationSession` whose `start()` answers the way the
/// system can, so `SystemWebAuthenticator` runs without a window, a user or
/// Google. The superclass gets an inert handler; only the script calls the
/// authenticator's.
final class ScriptedWebSession: ASWebAuthenticationSession, @unchecked Sendable {
    enum Refusal: Sendable, CaseIterable {
        /// `start()` returns false and the handler never fires.
        case silently
        /// The handler fires inside `start()`, which then returns false: an
        /// anchor the system cannot use (TestFlight build 1012's crash).
        case reportingDuringStart
        /// `start()` returns false, then the handler fires when the session is
        /// released, which cancels it.
        case reportingOnRelease
    }

    enum Script {
        /// Presents, and the user finishes on a later main-actor turn.
        case presents(answer: @MainActor (URL) -> (URL?, (any Error)?))
        case refuses(Refusal)
    }

    private let url: URL
    private let script: Script
    private let completion: ASWebAuthenticationSession.CompletionHandler

    init(url: URL, callbackURLScheme: String, script: Script, completion: @escaping CompletionHandler) {
        self.url = url
        self.script = script
        self.completion = completion
        super.init(url: url, callback: .customScheme(callbackURLScheme)) { _, _ in }
    }

    deinit {
        if case .refuses(.reportingOnRelease) = script {
            completion(nil, ASWebAuthenticationSessionError(.canceledLogin))
        }
    }

    override func start() -> Bool {
        switch script {
        case .presents:
            Task { @MainActor in
                guard case let .presents(answer) = self.script else { return }
                let (callback, error) = answer(self.url)
                self.completion(callback, error)
            }
            return true
        case .refuses(.reportingDuringStart):
            completion(nil, ASWebAuthenticationSessionError(.presentationContextInvalid))
            return false
        case .refuses(.silently), .refuses(.reportingOnRelease):
            return false
        }
    }
}

/// `SystemWebAuthenticator` itself, under each answer the system can give.
/// A continuation resumed twice traps the app, so every refusal must end the
/// attempt exactly once.
@MainActor
struct SystemWebAuthenticatorTests {
    private func signIn(
        _ script: ScriptedWebSession.Script,
        exchange: RecordingExchange = RecordingExchange(status: 200, json: tokenResponse)
    ) async throws -> GoogleSignInOutcome {
        let authenticator = SystemWebAuthenticator { url, scheme, completion in
            ScriptedWebSession(url: url, callbackURLScheme: scheme, script: script, completion: completion)
        }
        return try await GoogleSignIn(
            configuration: PKCEFixture.configuration(),
            authenticator: authenticator,
            exchange: exchange.exchange
        ).signIn()
    }

    @Test(
        "a session the system refuses ends the attempt once, as browserUnavailable",
        arguments: ScriptedWebSession.Refusal.allCases
    )
    func refusalResumesOnce(_ refusal: ScriptedWebSession.Refusal) async throws {
        let exchange = RecordingExchange(status: 200, json: tokenResponse)
        await #expect(throws: GoogleSignInFailure.browserUnavailable) {
            try await signIn(.refuses(refusal), exchange: exchange)
        }
        #expect(exchange.requests.isEmpty)
    }

    @Test("a consent completed in the sheet yields the id token")
    func completedConsent() async throws {
        let outcome = try await signIn(.presents { url in
            let state = FakeWebAuthenticator.state(of: url)
            return (URL(string: "\(PKCEFixture.scheme):/oauth2redirect?state=\(state)&code=4/abc")!, nil)
        })
        #expect(outcome == .idToken("header.payload.signature"))
    }

    @Test("closing the sheet is a cancellation, not an error")
    func closedSheet() async throws {
        let outcome = try await signIn(.presents { _ in
            (nil, ASWebAuthenticationSessionError(.canceledLogin))
        })
        #expect(outcome == .cancelled)
    }
}
