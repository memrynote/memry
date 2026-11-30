import AuthenticationServices
import Foundation
import UIKit

// T148. Google sign-in on iOS, research R14's decision implemented exactly:
// `ASWebAuthenticationSession` with authorization code plus PKCE against the
// iOS OAuth client, the code exchanged by the app as a public client with no
// secret, and **no GoogleSignIn-iOS SDK anywhere in the target** — the vendor
// SDK's privacy manifest declares linked coarse location, device ID and usage
// data for analytics, which would land on the App Store listing of an
// end-to-end-encrypted notes app.
//
// `prefersEphemeralWebBrowserSession = true` is not a preference here. Without
// it the sheet shares Safari's cookie jar, so signing out of Memry leaves a
// Google session that signs the next person straight back in, and the first
// sign-in on a shared phone silently offers the previous owner's account.
//
// ## Where this stops, and who spends what it produces
//
// This file stops at the ID token, which is the shell's whole share of the
// work. **Nothing here reaches `POST /auth/oauth/google/native`, and nothing
// here should**: that request needs a `sessionNonce` the core mints and holds
// privately and a `devicePublicKey` derived from the signing key inside the
// core's `SecureStore`, and the `setupToken` it answers with has to land in
// the core's own token store (chapter 02 §2.13). There is no arrangement of
// the exported surface in which a shell assembles it.
//
// T148 shipped with no Google button on purpose, because no exported method
// accepted a provider token and a button that runs a real consent screen and
// then cannot sign anyone in is worse than no button. T163 exported
// `begin_provider_sign_in` and `complete_provider_sign_in`; **T165 wires the
// button**, in `SignInViewModel.signInWithGoogle()`, and supplies this flow's
// `exchange` through the one `Transport` seam (`GoogleTokenExchange`).

/// How this app opens the system's web-authentication sheet.
///
/// A seam only so the flow above it is testable: `ASWebAuthenticationSession`
/// needs a window, a user, and a real Google consent screen, none of which
/// exist in CI. **The real implementation is still asserted directly** — see
/// `SystemWebAuthenticator.makeSession`, whose `prefersEphemeralWebBrowserSession`
/// a test reads off a genuine `ASWebAuthenticationSession`.
@MainActor
protocol GoogleWebAuthenticator: Sendable {
    /// - Returns: the callback URL Google redirected to.
    /// - Throws: `ASWebAuthenticationSessionError` as the system reported it,
    ///   so the one place that decides what `canceledLogin` means is the flow.
    func authenticate(url: URL, callbackURLScheme: String) async throws -> URL
}

/// The production authenticator.
@MainActor
final class SystemWebAuthenticator: NSObject, GoogleWebAuthenticator {
    typealias SessionFactory = @MainActor (
        URL, String, @escaping ASWebAuthenticationSession.CompletionHandler
    ) -> ASWebAuthenticationSession

    /// `makeSession` in the app. A test hands in a session whose `start()` it
    /// scripts, because the real one needs a window and a user.
    private let sessionFactory: SessionFactory

    init(makeSession: @escaping SessionFactory = SystemWebAuthenticator.makeSession) {
        sessionFactory = makeSession
        super.init()
    }

    /// Held for the sheet's lifetime. `ASWebAuthenticationSession` is
    /// cancelled when it deallocates, so a session that is only a local in
    /// `authenticate` closes itself the instant the function suspends.
    private var session: ASWebAuthenticationSession?

    /// The one place the session is configured, separated from presenting it
    /// so a test can read the flags off a real instance.
    static func makeSession(
        url: URL,
        callbackURLScheme: String,
        completion: @escaping ASWebAuthenticationSession.CompletionHandler
    ) -> ASWebAuthenticationSession {
        let session = ASWebAuthenticationSession(
            url: url,
            callback: .customScheme(callbackURLScheme),
            completionHandler: completion
        )
        // R14. See the file comment: shared cookies are how one person's
        // Google account signs in as the next person's.
        session.prefersEphemeralWebBrowserSession = true
        return session
    }

    func authenticate(url: URL, callbackURLScheme: String) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            // A refused `start()` and the completion handler are not
            // exclusive: the system can call the handler inside `start()` and
            // then return false, or call it when the refused session is
            // released. Resuming twice traps (TestFlight build 1012), so the
            // first answer wins and the rest are dropped.
            var pending: CheckedContinuation<URL, any Error>? = continuation
            func finish(_ result: Result<URL, any Error>) {
                pending?.resume(with: result)
                pending = nil
            }
            let session = sessionFactory(url, callbackURLScheme) { callback, error in
                if let callback {
                    finish(.success(callback))
                } else {
                    finish(.failure(error ?? GoogleSignInFailure.callbackUnreadable))
                }
            }
            session.presentationContextProvider = self
            self.session = session
            guard session.start() else {
                self.session = nil
                finish(.failure(GoogleSignInFailure.browserUnavailable))
                return
            }
        }
    }
}

extension SystemWebAuthenticator: ASWebAuthenticationPresentationContextProviding {
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        let window = PresentingWindow.resolve()
        // An empty anchor makes the system refuse with
        // `presentationContextInvalid`, which surfaces as
        // `browserUnavailable`. That is the honest outcome for an app with no
        // window: better a named refusal than a sheet attached to nothing.
        return window ?? ASPresentationAnchor()
    }
}

/// How one attempt ended.
///
/// Cancellation is a **case**, not an error, which is R14's "treat
/// `canceledLogin` as a non-error" made structural: a caller cannot forget to
/// special-case it, because it never arrives in a `catch`.
enum GoogleSignInOutcome: Sendable, Equatable {
    case idToken(String)
    case cancelled
}

/// T165. The shell's whole share of a Google sign-in, as one call.
///
/// A closure rather than a protocol so `SignInViewModel` can be handed a
/// scripted one without a second conformance, and so the production value is
/// literally `GoogleSignIn.signIn` rather than a wrapper that could drift from
/// it.
typealias GoogleSignInFlow = @MainActor @Sendable () async throws -> GoogleSignInOutcome

/// The flow: build the request, run the sheet, read the callback, exchange the
/// code.
struct GoogleSignIn: Sendable {
    /// The token exchange's transport, supplied by whoever constructs this.
    ///
    /// **There is no default, and this file constructs no `URLSession`.**
    /// `scripts/check-architecture-boundaries.js` refuses one anywhere outside
    /// `Memry/Seams/`, and it is right to: a second network path is one the
    /// core cannot see, cannot retry and cannot kill-switch. The code exchange
    /// is a real second path, and deciding where it lives — a seam beside
    /// `URLSessionTransport`, or the core driving the exchange through the
    /// `Transport` it already owns — belongs with the task that supplies this
    /// flow's call site, not with this one. Leaving the parameter required is
    /// what stops that decision being made here by accident.
    typealias Exchange = @Sendable (URLRequest) async throws -> (Data, URLResponse)

    let configuration: GoogleSignInConfiguration
    private let authenticator: any GoogleWebAuthenticator
    private let exchange: Exchange

    init(
        configuration: GoogleSignInConfiguration,
        authenticator: any GoogleWebAuthenticator,
        exchange: @escaping Exchange
    ) {
        self.configuration = configuration
        self.authenticator = authenticator
        self.exchange = exchange
    }

    /// - Throws: `GoogleSignInFailure`, and nothing else.
    func signIn() async throws -> GoogleSignInOutcome {
        let request = try GoogleAuthorizationRequest(configuration: configuration)
        let authorizationURL = try request.authorizationURL()
        let callback: URL
        do {
            callback = try await authenticator.authenticate(
                url: authorizationURL,
                callbackURLScheme: configuration.callbackURLScheme
            )
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            Log.auth.info("google sign-in cancelled in the browser", .code("googleSignIn.cancelled"))
            return .cancelled
        } catch let failure as GoogleSignInFailure {
            throw failure
        } catch {
            // Every other `ASWebAuthenticationSessionError` — no presentation
            // context, an invalid one — is Memry failing to present a sheet,
            // not Google refusing anything.
            throw GoogleSignInFailure.browserUnavailable
        }

        let code: String
        do {
            code = try request.authorizationCode(from: callback)
        } catch GoogleSignInFailure.userCancelled {
            // `error=access_denied`: the same decision as closing the sheet,
            // reached through the other door.
            Log.auth.info("google sign-in declined at the consent screen", .code("googleSignIn.cancelled"))
            return .cancelled
        }
        let idToken = try await exchangeCode(code, for: request)
        return .idToken(idToken)
    }

    /// RFC 6749 §4.1.3 plus RFC 7636 §4.5, as a public client: no secret, the
    /// verifier is the proof.
    private func exchangeCode(_ code: String, for request: GoogleAuthorizationRequest) async throws -> String {
        guard let url = URL(string: GoogleSignInConfiguration.tokenEndpoint) else {
            throw GoogleSignInFailure.notConfigured
        }
        var post = URLRequest(url: url)
        post.httpMethod = "POST"
        post.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        post.httpBody = try Self.formEncoded([
            ("client_id", configuration.clientID),
            ("code", code),
            ("code_verifier", request.codeVerifier),
            ("grant_type", "authorization_code"),
            ("redirect_uri", configuration.redirectURI)
        ])

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await exchange(post)
        } catch {
            throw GoogleSignInFailure.transportFailed
        }

        guard let http = response as? HTTPURLResponse else {
            throw GoogleSignInFailure.tokenExchangeUnreadable
        }
        guard (200 ..< 300).contains(http.statusCode) else {
            // The status is logged and never rendered: a number the user
            // cannot use. It does decide the recourse — see `GoogleSignInCopy`.
            Log.auth.error("google token exchange refused", .status(http.statusCode))
            throw GoogleSignInFailure.tokenExchangeRefused(status: http.statusCode)
        }
        // A 2xx with no `id_token` is not "no token": it is an answer this app
        // could not use, and it must not read as a refusal or as a success.
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let idToken = object["id_token"] as? String,
              !idToken.isEmpty else {
            Log.auth.error("google token exchange carried no id token", .status(http.statusCode))
            throw GoogleSignInFailure.tokenExchangeUnreadable
        }
        return idToken
    }

    /// `application/x-www-form-urlencoded`, encoded by hand.
    ///
    /// `URLComponents.percentEncodedQuery` does **not** encode `+`, and a `+`
    /// in an authorization code or a verifier is read as a space by every form
    /// parser — a sign-in that fails for one user in sixty-four with no
    /// diagnosable cause. The allowed set here is RFC 3986's unreserved
    /// characters and nothing else.
    static func formEncoded(_ fields: [(String, String)]) throws -> Data {
        var unreserved = CharacterSet.alphanumerics
        unreserved.insert(charactersIn: "-._~")
        var pairs: [String] = []
        for (name, value) in fields {
            guard let encoded = value.addingPercentEncoding(withAllowedCharacters: unreserved) else {
                throw GoogleSignInFailure.tokenExchangeUnreadable
            }
            pairs.append("\(name)=\(encoded)")
        }
        return Data(pairs.joined(separator: "&").utf8)
    }
}
