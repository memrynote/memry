package com.memrynote.app.features.auth

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogLevel
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryAuthState
import com.memrynote.app.core.telemetry.TelemetryBatch
import com.memrynote.app.core.telemetry.TelemetryContext
import com.memrynote.app.core.telemetry.TelemetryEvent
import com.memrynote.app.core.telemetry.TelemetryJson
import com.memrynote.app.core.telemetry.TelemetryQueueStorage
import com.memrynote.app.core.telemetry.TelemetrySending
import com.memrynote.app.features.unlock.AccountKeyConfirmationStore
import com.memrynote.app.features.unlock.EncryptionGateState
import com.memrynote.app.features.unlock.FakeKeyConfirmationStorage
import com.memrynote.app.seams.GoogleSignInFailure
import com.memrynote.app.seams.GoogleSignInFailureKind
import com.memrynote.app.seams.GoogleSignInFlow
import com.memrynote.app.seams.GoogleSignInOutcome
import com.memrynote.core.AccountDevice
import com.memrynote.core.ApiException
import com.memrynote.core.AuthException
import com.memrynote.core.AuthProvider
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.AuthState
import com.memrynote.core.BillingStatus
import com.memrynote.core.CheckoutToken
import com.memrynote.core.DeviceApprover
import com.memrynote.core.KeyMaterial
import com.memrynote.core.ProviderSignInOutcome
import com.memrynote.core.StorageUsage
import com.memrynote.core.TelemetryDelivery
import com.memrynote.core.TransportException
import com.memrynote.core.VaultSummary
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SignInStoreTest {
    private val fakeStrings =
        ErrorStrings { id, args ->
            if (args.isEmpty()) "res:$id" else "res:$id(${args.joinToString(",")})"
        }
    private val mapping = ErrorMapping(fakeStrings, Log.capturing { _, _ -> })
    private val shellErrors = ShellErrors(fakeStrings)

    private class FakeSession(initial: AuthState) : AuthSessionInterface {
        var currentState: AuthState = initial
        var onRequestEmailCode: suspend (String) -> AuthState = { email ->
            AuthState.AwaitingOtp(email).also { currentState = it }
        }
        var onResendEmailCode: suspend () -> Unit = {}
        var onVerifyEmailCode: suspend (String) -> AuthState = {
            AuthState.SetupPending.also { currentState = it }
        }
        var onRegisterDevice: suspend () -> AuthState = {
            AuthState.Registered.also { currentState = it }
        }
        var onRenewSetupToken: suspend () -> AuthState = {
            AuthState.SetupPending.also { currentState = it }
        }
        var onSignOut: suspend () -> AuthState = {
            AuthState.SignedOut.also { currentState = it }
        }
        var onBeginProvider: (AuthProvider) -> AuthState = {
            AuthState.AwaitingProviderToken("google").also { currentState = it }
        }
        var onAbandonProvider: () -> AuthState = {
            AuthState.SignedOut.also { currentState = it }
        }
        var onCompleteProvider: suspend (String) -> ProviderSignInOutcome = {
            currentState = AuthState.SetupPending
            ProviderSignInOutcome(
                state = AuthState.SetupPending,
                isNewUser = false,
                needsSetup = false,
                isPaid = null,
                encryptionKeyState = null
            )
        }
        var onAbandonEmail: () -> AuthState = {
            AuthState.SessionExpired.also { currentState = it }
        }
        var onAbandonSetup: () -> AuthState = {
            AuthState.SessionExpired.also { currentState = it }
        }

        val calls = mutableListOf<String>()

        override fun state(): AuthState = currentState

        override suspend fun requestEmailCode(email: String): AuthState {
            calls.add("requestEmailCode:$email")
            return onRequestEmailCode(email)
        }

        override suspend fun resendEmailCode() {
            calls.add("resendEmailCode")
            onResendEmailCode()
        }

        override suspend fun verifyEmailCode(code: String): AuthState {
            calls.add("verifyEmailCode:$code")
            return onVerifyEmailCode(code)
        }

        override suspend fun registerDevice(): AuthState {
            calls.add("registerDevice")
            return onRegisterDevice()
        }

        override suspend fun renewSetupToken(): AuthState {
            calls.add("renewSetupToken")
            return onRenewSetupToken()
        }

        override suspend fun signOut(): AuthState {
            calls.add("signOut")
            return onSignOut()
        }

        override fun beginProviderSignIn(provider: AuthProvider): AuthState {
            calls.add("beginProviderSignIn:${provider.name}")
            return onBeginProvider(provider)
        }

        override fun abandonProviderSignIn(): AuthState {
            calls.add("abandonProviderSignIn")
            return onAbandonProvider()
        }

        override suspend fun completeProviderSignIn(idToken: String): ProviderSignInOutcome {
            calls.add("completeProviderSignIn:$idToken")
            return onCompleteProvider(idToken)
        }

        override fun abandonEmailSignIn(): AuthState {
            calls.add("abandonEmailSignIn")
            return onAbandonEmail()
        }

        override fun abandonSetup(): AuthState {
            calls.add("abandonSetup")
            return onAbandonSetup()
        }

        override fun restore(): AuthState = currentState

        override fun markRevoked(): AuthState = AuthState.Revoked

        override suspend fun refresh(): AuthState = currentState

        override suspend fun billing(): BillingStatus = error("unused")

        override suspend fun completeAccountSetup(kdfSaltBase64: String, keyVerifier: String) = error("unused")

        override suspend fun deleteVault(vaultId: String) = error("unused")

        override suspend fun devices(): List<AccountDevice> = error("unused")

        override suspend fun keyMaterial(): KeyMaterial = error("unused")

        override suspend fun keyMaterialIfConfigured(): KeyMaterial? = error("unused")

        override suspend fun createFreshVault(): Nothing = error("unexpected createFreshVault")

        override suspend fun mobileVaults(history: String?): Nothing = error("unexpected mobileVaults")

        override suspend fun cloudResetStatus(): Nothing = error("unexpected cloudResetStatus")

        override suspend fun requestCloudResetCode(): Nothing = error("unexpected requestCloudResetCode")

        override suspend fun scheduleCloudReset(challengeId: String, code: String, confirmation: String): Nothing =
            error("unexpected scheduleCloudReset")

        override suspend fun recoverPendingReset(masterKey: ByteArray, requestId: String): Nothing =
            error("unexpected recoverPendingReset")

        override suspend fun retryPendingRecovery(): Nothing = error("unexpected retryPendingRecovery")

        override suspend fun cancelCloudReset(requestId: String): Nothing = error("unexpected cancelCloudReset")

        override suspend fun renameDevice(id: String, name: String) = error("unused")

        override suspend fun revokeDevice(id: String) = error("unused")

        override suspend fun storage(): StorageUsage = error("unused")

        override suspend fun vaults(): List<VaultSummary> = error("unused")

        override suspend fun billingPortalUrl(): String = error("unused")

        override suspend fun checkoutToken(): CheckoutToken = error("unused")

        override suspend fun refreshBilling(): BillingStatus = error("unused")

        override suspend fun registerMobileVault(vaultId: String, name: String, history: String?) = error("unused")

        override suspend fun submitAppStoreTransaction(signedTransactionInfo: String): BillingStatus = error("unused")

        override suspend fun sendFeedback(payloadJson: ByteArray) = error("unused")

        override fun deviceApprover(): DeviceApprover = error("unused")

        override suspend fun sendTelemetry(batchJson: ByteArray): TelemetryDelivery = TelemetryDelivery.ACCEPTED
    }

    private class MemoryQueue : TelemetryQueueStorage {
        private var saved = emptyList<TelemetryEvent>()

        override fun load(): List<TelemetryEvent> = saved

        override fun save(events: List<TelemetryEvent>) {
            saved = events
        }
    }

    private fun TestScope.makeTelemetry(): Pair<Telemetry, MutableList<TelemetryBatch>> {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val sent = mutableListOf<TelemetryBatch>()
        val telemetry =
            Telemetry(
                store = MemoryQueue(),
                scope = backgroundScope,
                dispatcher = dispatcher,
                log = Log.capturing { _, _ -> }
            )
        return telemetry to sent
    }

    private fun TestScope.makeStore(
        session: FakeSession,
        google: GoogleSignInFlow? = null,
        telemetry: Telemetry? = null,
        keyConfirmation: AccountKeyConfirmationStore? = null,
        logs: MutableList<Pair<LogLevel, String>> = mutableListOf()
    ): SignInStore {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val actualTelemetry = telemetry ?: makeTelemetry().first
        return SignInStore(
            session = session,
            executor = CoreExecutor(threadName = "test-signin", awaitDispatcher = dispatcher),
            mapping = mapping,
            errors = shellErrors,
            initial = session.currentState,
            google = google,
            telemetry = actualTelemetry,
            keyConfirmation = keyConfirmation,
            scope = this,
            log = Log.capturing { level, line -> logs.add(level to line) }
        )
    }

    @Test
    fun capsCodeRequestsAtThreePerAddressResetsOnChangeAndCountsResendAndFailures() = runTest {
        val session = FakeSession(AuthState.SignedOut)
        val store = makeStore(session)

        store.email = "alice@example.com"
        store.execute(SignInAction.SEND_CODE)
        assertEquals(1, store.codeRequestsUsed)
        assertEquals(AuthState.AwaitingOtp("alice@example.com"), store.state.value)

        store.execute(SignInAction.RESEND)
        assertEquals(2, store.codeRequestsUsed)

        session.onResendEmailCode = { throw ApiException.Transport(TransportException.Offline()) }
        store.execute(SignInAction.RESEND)
        assertEquals(3, store.codeRequestsUsed)
        assertEquals(ErrorCode("transport.offline"), store.error.value?.code)

        // Fourth attempt is blocked locally without hitting the session.
        val countBeforeFourth = session.calls.size
        store.execute(SignInAction.RESEND)
        assertEquals(countBeforeFourth, session.calls.size)
        assertEquals(ErrorCode("signIn.codeRequestsSpent"), store.error.value?.code)

        // Switching address resets the budget.
        session.currentState = AuthState.SignedOut
        store.email = "bob@example.com"
        store.execute(SignInAction.SEND_CODE)
        assertEquals(1, store.codeRequestsUsed)
        assertEquals(AuthState.AwaitingOtp("bob@example.com"), store.state.value)
    }

    @Test
    fun verifiesSixDigitsExtractsPastedDigitsClearsRejectedKeepsRateLimitedAndAutoRegisters() = runTest {
        val session = FakeSession(AuthState.AwaitingOtp("alice@example.com"))
        val store = makeStore(session)

        store.code = "12345"
        store.execute(SignInAction.VERIFY)
        assertEquals(ErrorCode("signIn.codeNotSixDigits"), store.error.value?.code)
        assertTrue(session.calls.isEmpty())

        // Rate-limited verify preserves the code.
        session.onVerifyEmailCode = { throw ApiException.RateLimited(60UL, "slow") }
        store.code = "123456"
        store.execute(SignInAction.VERIFY)
        assertEquals(ErrorCode("api.rateLimited"), store.error.value?.code)
        assertEquals("123456", store.code)

        // Rejected verify clears the code.
        session.onVerifyEmailCode = { throw ApiException.Status(401u, "AUTH_INVALID_OTP", "bad") }
        store.execute(SignInAction.VERIFY)
        assertEquals("", store.code)
        assertEquals(AuthState.AwaitingOtp("alice@example.com"), store.state.value)

        // Pasted text with six digits succeeds and auto-registers SetupPending -> Registered.
        session.onVerifyEmailCode = { digits ->
            assertEquals("654321", digits)
            AuthState.SetupPending.also { session.currentState = it }
        }
        store.code = "your code is 654321"
        store.execute(SignInAction.VERIFY)
        assertEquals("", store.code)
        assertEquals(AuthState.Registered, store.state.value)
        assertTrue(session.calls.contains("registerDevice"))
    }

    @Test
    fun renewSetupAutoRegistersAndFailedRegisterStaysOnSetupPending() = runTest {
        val session = FakeSession(AuthState.SetupExpired)
        session.onRegisterDevice = { throw ApiException.Transport(TransportException.Offline()) }
        val confirmation = AccountKeyConfirmationStore(FakeKeyConfirmationStorage())
        confirmation.markConfirmed(keyVerifier = "legacy")
        val store = makeStore(session, keyConfirmation = confirmation)

        store.execute(SignInAction.RENEW_SETUP)
        assertTrue(confirmation.isConfirmed)
        assertEquals(AuthState.SetupPending, store.state.value)
        assertEquals(ErrorCode("transport.offline"), store.error.value?.code)

        session.onRegisterDevice = { AuthState.Registered.also { session.currentState = it } }
        store.execute(SignInAction.REGISTER_DEVICE)
        assertEquals(AuthState.Registered, store.state.value)
        assertFalse(confirmation.isConfirmed)
        assertEquals(EncryptionGateState.VerificationRequired, confirmation.verificationFallback(ByteArray(32), null))
        assertNull(store.error.value)
    }

    @Test
    fun expiredSessionReconnectsDirectlyAndCancelPreservesIdentityWithoutSignOut() = runTest {
        val session = FakeSession(AuthState.SessionExpired)
        val store = makeStore(session)

        assertFalse(store.isEnabled(SignInAction.START_OVER))
        assertFalse(store.isReconnecting)
        assertEquals(AuthState.SessionExpired, store.rootState.value)

        // Start email reconnect -> rootState remains SessionExpired while form advances.
        store.email = "kaan@memrynote.com"
        store.execute(SignInAction.SEND_CODE)
        assertEquals(AuthState.AwaitingOtp("kaan@memrynote.com"), store.state.value)
        assertTrue(store.isReconnecting)
        assertEquals(AuthState.SessionExpired, store.rootState.value)
        assertTrue(store.isEnabled(SignInAction.CANCEL_RECONNECT))

        // Cancel reconnect abandons email attempt and never calls signOut.
        store.code = "123"
        store.execute(SignInAction.CANCEL_RECONNECT)
        assertEquals(AuthState.SessionExpired, store.state.value)
        assertEquals("", store.code)
        assertFalse(store.isReconnecting)
        assertTrue(session.calls.contains("abandonEmailSignIn"))
        assertFalse(session.calls.contains("signOut"))

        // Failed registration during reconnect -> SetupPending -> cancelReconnect calls abandonSetup.
        session.onVerifyEmailCode = { AuthState.SetupPending.also { session.currentState = it } }
        session.onRegisterDevice = { throw ApiException.Transport(TransportException.Offline()) }
        store.execute(SignInAction.SEND_CODE)
        store.code = "123456"
        store.execute(SignInAction.VERIFY)
        assertEquals(AuthState.SetupPending, store.state.value)
        assertTrue(store.isReconnecting)
        assertEquals(AuthState.SessionExpired, store.rootState.value)

        store.execute(SignInAction.CANCEL_RECONNECT)
        assertEquals(AuthState.SessionExpired, store.state.value)
        assertTrue(session.calls.contains("abandonSetup"))
        assertFalse(session.calls.contains("signOut"))
    }

    @Test
    fun revokedDeviceAllowsStartOverAndCallsSignOut() = runTest {
        val session = FakeSession(AuthState.Revoked)
        val store = makeStore(session)

        assertTrue(store.isEnabled(SignInAction.START_OVER))
        store.execute(SignInAction.START_OVER)
        assertEquals(AuthState.SignedOut, store.state.value)
        assertTrue(session.calls.contains("signOut"))
    }

    @Test
    fun googleSignInHandlesUnconfiguredCancelFailureServerRefusalAndSuccess() = runTest {
        val session = FakeSession(AuthState.SignedOut)
        val unconfigured = makeStore(session, google = null)
        unconfigured.execute(SignInAction.SIGN_IN_WITH_GOOGLE)
        assertEquals(ErrorCode("googleSignIn.notConfigured"), unconfigured.error.value?.code)
        assertTrue(session.calls.isEmpty())

        // Cancelled: silent error, abandons provider state.
        val cancelled = makeStore(session, google = GoogleSignInFlow { GoogleSignInOutcome.Cancelled })
        cancelled.execute(SignInAction.SIGN_IN_WITH_GOOGLE)
        assertNull(cancelled.error.value)
        assertEquals(AuthState.SignedOut, cancelled.state.value)
        assertEquals(listOf("beginProviderSignIn:GOOGLE", "abandonProviderSignIn"), session.calls)

        // Failure from Credential Manager: shows error and abandons.
        session.calls.clear()
        val noAccount =
            makeStore(
                session,
                google = GoogleSignInFlow { throw GoogleSignInFailure(GoogleSignInFailureKind.NO_ACCOUNT) }
            )
        noAccount.execute(SignInAction.SIGN_IN_WITH_GOOGLE)
        assertEquals(ErrorCode("googleSignIn.noAccount"), noAccount.error.value?.code)
        assertEquals(listOf("beginProviderSignIn:GOOGLE", "abandonProviderSignIn"), session.calls)

        // Server refusal on completeProviderSignIn: does NOT abandon.
        session.calls.clear()
        session.onCompleteProvider = {
            session.currentState = AuthState.SignedOut
            throw ApiException.Status(401u, "AUTH_INVALID_TOKEN", "bad")
        }
        val serverRefused = makeStore(session, google = GoogleSignInFlow { GoogleSignInOutcome.IdToken("tok-1") })
        serverRefused.execute(SignInAction.SIGN_IN_WITH_GOOGLE)
        assertEquals(ErrorCode("api.statusRefused"), serverRefused.error.value?.code)
        assertFalse(session.calls.contains("abandonProviderSignIn"))

        // Happy path: completes provider sign-in and auto-registers.
        session.calls.clear()
        session.onCompleteProvider = {
            session.currentState = AuthState.SetupPending
            ProviderSignInOutcome(AuthState.SetupPending, false, false, null, null)
        }
        val happy = makeStore(session, google = GoogleSignInFlow { GoogleSignInOutcome.IdToken("tok-2") })
        happy.execute(SignInAction.SIGN_IN_WITH_GOOGLE)
        assertEquals(AuthState.Registered, happy.state.value)
        assertEquals(
            listOf("beginProviderSignIn:GOOGLE", "completeProviderSignIn:tok-2", "registerDevice"),
            session.calls
        )
    }

    @Test
    fun abandonFailureLogsAndRereadsStateAndConcurrentActionIsRefused() = runTest {
        val gate = CompletableDeferred<Unit>()
        val session = FakeSession(AuthState.SignedOut)
        session.onRequestEmailCode = { email ->
            gate.await()
            AuthState.AwaitingOtp(email).also { session.currentState = it }
        }
        val store = makeStore(session)
        store.email = "a@b.com"

        val first = launch { store.execute(SignInAction.SEND_CODE) }
        advanceUntilIdle()
        assertEquals(SignInAction.SEND_CODE, store.runningAction.value)
        assertFalse(store.isEnabled(SignInAction.SEND_CODE))

        // Second call while running does nothing.
        store.execute(SignInAction.SIGN_IN_WITH_GOOGLE)
        assertEquals(listOf("requestEmailCode:a@b.com"), session.calls)

        gate.complete(Unit)
        first.join()
        assertNull(store.runningAction.value)

        // Abandon failure logs error and re-reads state.
        val logs = mutableListOf<Pair<LogLevel, String>>()
        val session2 = FakeSession(AuthState.SignedOut)
        session2.onAbandonProvider = {
            session2.currentState = AuthState.SignedOut
            throw AuthException.InvalidState("abandon", "SignedOut")
        }
        val store2 =
            makeStore(
                session2,
                google = GoogleSignInFlow { GoogleSignInOutcome.Cancelled },
                logs = logs
            )
        store2.execute(SignInAction.SIGN_IN_WITH_GOOGLE)
        assertTrue(logs.any { it.first == LogLevel.ERROR && it.second.contains("could not be abandoned") })
        assertEquals(AuthState.SignedOut, store2.state.value)
    }

    @Test
    fun rendersVisibleErrorCodeOnlyForUnrecognisedUpdatesTelemetryAndRethrowsCancellation() = runTest {
        val session = FakeSession(AuthState.SignedOut)
        val (telemetry, sent) = makeTelemetry()
        telemetry.start(
            context =
                TelemetryContext(
                    installId = "11111111-1111-4111-8111-111111111111",
                    sessionId = "22222222-2222-4222-8222-222222222222",
                    appVersion = "0.1.0",
                    buildChannel = "staging",
                    locale = "en-US",
                    timezoneOffsetMinutes = 0,
                    arch = "arm64"
                ),
            allowed = true,
            enabled = true,
            previousVersion = null
        )
        telemetry.attach(
            TelemetrySending { bytes ->
                sent.add(TelemetryJson.decodeFromString<TelemetryBatch>(bytes.decodeToString()))
                TelemetryDelivery.ACCEPTED
            }
        )

        val store = makeStore(session, telemetry = telemetry)

        // Mapped error has null visibleErrorCode.
        session.onRequestEmailCode = { throw ApiException.Transport(TransportException.Offline()) }
        store.email = "user@example.com"
        store.execute(SignInAction.SEND_CODE)
        assertNull(store.visibleErrorCode())

        // Unrecognised error exposes its code.
        session.onRequestEmailCode = { throw IllegalStateException("boom") }
        store.execute(SignInAction.SEND_CODE)
        assertEquals("shell.unrecognised", store.visibleErrorCode())

        // CancellationException is rethrown and never recorded.
        session.onRequestEmailCode = { throw CancellationException("cancelled") }
        store.email = "other@example.com"
        var caughtCancellation = false
        try {
            store.execute(SignInAction.SEND_CODE)
        } catch (_: CancellationException) {
            caughtCancellation = true
        }
        assertTrue(caughtCancellation)
        assertNull(store.error.value)
        assertNull(store.runningAction.value)

        // Transition to Registered updates telemetry authState to SIGNED_IN.
        session.currentState = AuthState.SetupPending
        store.execute(SignInAction.REGISTER_DEVICE)
        advanceUntilIdle()
        telemetry.flush()
        advanceUntilIdle()
        assertNotNull(sent.lastOrNull())
        assertEquals(TelemetryAuthState.SIGNED_IN, sent.last().authState)
    }
}
