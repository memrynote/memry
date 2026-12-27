package com.memrynote.app.seams

import android.content.Context
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.Credential
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.GetCredentialUnsupportedException
import androidx.credentials.exceptions.NoCredentialException
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.android.libraries.identity.googleid.GoogleIdTokenParsingException
import com.memrynote.app.app.ActivityContextProvider
import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

sealed interface GoogleSignInOutcome {
    data class IdToken(val token: String) : GoogleSignInOutcome

    data object Cancelled : GoogleSignInOutcome
}

enum class GoogleSignInFailureKind {
    NOT_CONFIGURED,
    NO_ACCOUNT,
    UNAVAILABLE,
    PROVIDER_REFUSED,
    TOKEN_UNREADABLE
}

class GoogleSignInFailure(val kind: GoogleSignInFailureKind) : Exception()

fun interface GoogleSignInFlow {
    suspend fun signIn(): GoogleSignInOutcome
}

sealed interface FetchedGoogleCredential {
    data class IdToken(val token: String) : FetchedGoogleCredential

    data object Unreadable : FetchedGoogleCredential
}

fun interface CredentialGetter {
    suspend fun get(context: Context, serverClientId: String): FetchedGoogleCredential
}

fun interface CredentialClearer {
    suspend fun clear()
}

class CredentialManagerGoogleSignIn(
    private val serverClientId: String,
    private val host: ActivityContextProvider,
    private val getter: CredentialGetter,
    private val clearer: CredentialClearer = CredentialClearer {},
    private val mainDispatcher: CoroutineDispatcher = Dispatchers.Main,
    private val log: Log = Log.auth
) : GoogleSignInFlow {
    override suspend fun signIn(): GoogleSignInOutcome {
        val clientId = validatedClientId(serverClientId)
            ?: throw GoogleSignInFailure(GoogleSignInFailureKind.NOT_CONFIGURED)
        val activityContext = host.context()
            ?: throw GoogleSignInFailure(GoogleSignInFailureKind.UNAVAILABLE)
        return fetchOutcome(activityContext, clientId)
    }

    suspend fun clearCredentialState() {
        clearer.clear()
    }

    private suspend fun fetchOutcome(context: Context, clientId: String): GoogleSignInOutcome = try {
        val fetched = withContext(mainDispatcher) { getter.get(context, clientId) }
        extractIdToken(fetched)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: GetCredentialCancellationException) {
        log.info("google sign-in cancelled", LogDetail.Code(ErrorCode("googleSignIn.cancelled")))
        GoogleSignInOutcome.Cancelled
    } catch (error: GetCredentialException) {
        throw mapCredentialException(error)
    }

    private fun mapCredentialException(error: GetCredentialException): GoogleSignInFailure = when (error) {
        is NoCredentialException -> GoogleSignInFailure(GoogleSignInFailureKind.NO_ACCOUNT)

        is GetCredentialProviderConfigurationException,
        is GetCredentialUnsupportedException -> GoogleSignInFailure(GoogleSignInFailureKind.UNAVAILABLE)

        else -> {
            log.error("google sign-in refused", LogDetail.Code(ErrorCode("googleSignIn.providerRefused")))
            GoogleSignInFailure(GoogleSignInFailureKind.PROVIDER_REFUSED)
        }
    }

    private fun extractIdToken(fetched: FetchedGoogleCredential): GoogleSignInOutcome.IdToken {
        val token = (fetched as? FetchedGoogleCredential.IdToken)?.token?.takeIf { it.isNotBlank() }
        if (token == null) {
            log.error("google credential was not an id token")
            throw GoogleSignInFailure(GoogleSignInFailureKind.TOKEN_UNREADABLE)
        }
        return GoogleSignInOutcome.IdToken(token)
    }

    companion object {
        private const val GOOGLE_CLIENT_ID_SUFFIX = ".apps.googleusercontent.com"

        fun create(
            appContext: Context,
            serverClientId: String,
            host: ActivityContextProvider
        ): CredentialManagerGoogleSignIn {
            val manager = CredentialManager.create(appContext)
            return CredentialManagerGoogleSignIn(
                serverClientId = serverClientId,
                host = host,
                getter =
                    CredentialGetter { context, clientId ->
                        val request = buildRequest(clientId)
                        parseCredential(manager.getCredential(context, request).credential)
                    },
                clearer = CredentialClearer { manager.clearCredentialState(ClearCredentialStateRequest()) }
            )
        }

        internal fun buildRequest(clientId: String): GetCredentialRequest {
            val option = GetSignInWithGoogleOption.Builder(clientId).build()
            return GetCredentialRequest.Builder().addCredentialOption(option).build()
        }

        internal fun parseCredential(credential: Credential): FetchedGoogleCredential {
            if (credential !is CustomCredential ||
                credential.type != GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL
            ) {
                return FetchedGoogleCredential.Unreadable
            }
            return try {
                val token = GoogleIdTokenCredential.createFrom(credential.data).idToken
                if (token.isBlank()) FetchedGoogleCredential.Unreadable else FetchedGoogleCredential.IdToken(token)
            } catch (_: GoogleIdTokenParsingException) {
                FetchedGoogleCredential.Unreadable
            }
        }

        internal fun validatedClientId(raw: String): String? {
            val trimmed = raw.trim()
            val valid =
                trimmed.isNotEmpty() &&
                    trimmed.none(Char::isWhitespace) &&
                    trimmed.endsWith(GOOGLE_CLIENT_ID_SUFFIX) &&
                    trimmed.removeSuffix(GOOGLE_CLIENT_ID_SUFFIX).isNotEmpty()
            return if (valid) trimmed else null
        }
    }
}
