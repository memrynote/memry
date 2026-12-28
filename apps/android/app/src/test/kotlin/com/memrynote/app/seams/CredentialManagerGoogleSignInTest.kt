package com.memrynote.app.seams

import android.content.Context
import android.content.ContextWrapper
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialCustomException
import androidx.credentials.exceptions.GetCredentialInterruptedException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.GetCredentialUnknownException
import androidx.credentials.exceptions.GetCredentialUnsupportedException
import androidx.credentials.exceptions.NoCredentialException
import com.memrynote.app.app.ActivityContextProvider
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogLevel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class CredentialManagerGoogleSignInTest {
    private val validClientId = "218961876160-testclient.apps.googleusercontent.com"
    private val dummyContext: Context = ContextWrapper(null)
    private val hostWithContext = ActivityContextProvider { dummyContext }

    @Test
    fun rejectsMalformedClientIdBeforeTouchingHostOrGetter() = runTest {
        var getterCalled = false
        var hostCalled = false
        val badIds =
            listOf(
                "",
                "   ",
                ".apps.googleusercontent.com",
                "not-a-google-id",
                "a b.apps.googleusercontent.com"
            )
        for (bad in badIds) {
            val flow =
                CredentialManagerGoogleSignIn(
                    serverClientId = bad,
                    host =
                        ActivityContextProvider {
                            hostCalled = true
                            dummyContext
                        },
                    getter =
                        CredentialGetter { _, _ ->
                            getterCalled = true
                            error("should not be called")
                        },
                    mainDispatcher = UnconfinedTestDispatcher(testScheduler),
                    log = Log.capturing { _, _ -> }
                )
            try {
                flow.signIn()
                fail("expected NOT_CONFIGURED for '$bad'")
            } catch (failure: GoogleSignInFailure) {
                assertEquals(GoogleSignInFailureKind.NOT_CONFIGURED, failure.kind)
            }
        }
        assertFalse(hostCalled)
        assertFalse(getterCalled)
    }

    @Test
    fun throwsUnavailableWhenNoActivityIsAttached() = runTest {
        var getterCalled = false
        val flow =
            CredentialManagerGoogleSignIn(
                serverClientId = validClientId,
                host = ActivityContextProvider { null },
                getter =
                    CredentialGetter { _, _ ->
                        getterCalled = true
                        error("should not be called")
                    },
                mainDispatcher = UnconfinedTestDispatcher(testScheduler),
                log = Log.capturing { _, _ -> }
            )
        try {
            flow.signIn()
            fail("expected UNAVAILABLE")
        } catch (failure: GoogleSignInFailure) {
            assertEquals(GoogleSignInFailureKind.UNAVAILABLE, failure.kind)
        }
        assertFalse(getterCalled)
    }

    @Test
    fun mapsCancellationAndAllCredentialExceptionsAndRethrowsCoroutineCancellation() = runTest {
        val logs = mutableListOf<Pair<LogLevel, String>>()
        val log = Log.capturing { level, line -> logs.add(level to line) }

        val cancelledFlow =
            CredentialManagerGoogleSignIn(
                serverClientId = validClientId,
                host = hostWithContext,
                getter = CredentialGetter { _, _ -> throw GetCredentialCancellationException("user@example.com") },
                mainDispatcher = UnconfinedTestDispatcher(testScheduler),
                log = log
            )
        assertEquals(GoogleSignInOutcome.Cancelled, cancelledFlow.signIn())
        assertTrue(logs.any { it.first == LogLevel.INFO && it.second.contains("googleSignIn.cancelled") })
        assertFalse(logs.any { it.second.contains("user@example.com") })

        val cases =
            listOf(
                NoCredentialException("secret-email") to GoogleSignInFailureKind.NO_ACCOUNT,
                GetCredentialProviderConfigurationException("secret") to GoogleSignInFailureKind.UNAVAILABLE,
                GetCredentialUnsupportedException("secret") to GoogleSignInFailureKind.UNAVAILABLE,
                GetCredentialInterruptedException("secret") to GoogleSignInFailureKind.PROVIDER_REFUSED,
                GetCredentialUnknownException("secret") to GoogleSignInFailureKind.PROVIDER_REFUSED,
                GetCredentialCustomException("custom", "secret") to GoogleSignInFailureKind.PROVIDER_REFUSED
            )
        for ((exception, expectedKind) in cases) {
            val flow =
                CredentialManagerGoogleSignIn(
                    serverClientId = validClientId,
                    host = hostWithContext,
                    getter = CredentialGetter { _, _ -> throw exception },
                    mainDispatcher = UnconfinedTestDispatcher(testScheduler),
                    log = log
                )
            try {
                flow.signIn()
                fail("expected $expectedKind for ${exception::class.simpleName}")
            } catch (failure: GoogleSignInFailure) {
                assertEquals(expectedKind, failure.kind)
            }
        }

        val coroutineCancelFlow =
            CredentialManagerGoogleSignIn(
                serverClientId = validClientId,
                host = hostWithContext,
                getter = CredentialGetter { _, _ -> throw CancellationException("scope cancelled") },
                mainDispatcher = UnconfinedTestDispatcher(testScheduler),
                log = log
            )
        var rethrown = false
        try {
            coroutineCancelFlow.signIn()
        } catch (_: CancellationException) {
            rethrown = true
        }
        assertTrue(rethrown)
    }

    @Test
    fun returnsIdTokenAndRejectsBlankOrUnreadableCredentials() = runTest {
        val successFlow =
            CredentialManagerGoogleSignIn(
                serverClientId = validClientId,
                host = hostWithContext,
                getter =
                    CredentialGetter { _, clientId ->
                        assertEquals(validClientId, clientId)
                        FetchedGoogleCredential.IdToken("eyJ-id-token")
                    },
                mainDispatcher = UnconfinedTestDispatcher(testScheduler),
                log = Log.capturing { _, _ -> }
            )
        assertEquals(GoogleSignInOutcome.IdToken("eyJ-id-token"), successFlow.signIn())

        for (bad in listOf(
            FetchedGoogleCredential.Unreadable,
            FetchedGoogleCredential.IdToken(""),
            FetchedGoogleCredential.IdToken("   ")
        )) {
            val flow =
                CredentialManagerGoogleSignIn(
                    serverClientId = validClientId,
                    host = hostWithContext,
                    getter = CredentialGetter { _, _ -> bad },
                    mainDispatcher = UnconfinedTestDispatcher(testScheduler),
                    log = Log.capturing { _, _ -> }
                )
            try {
                flow.signIn()
                fail("expected TOKEN_UNREADABLE for $bad")
            } catch (failure: GoogleSignInFailure) {
                assertEquals(GoogleSignInFailureKind.TOKEN_UNREADABLE, failure.kind)
            }
        }
    }
}
