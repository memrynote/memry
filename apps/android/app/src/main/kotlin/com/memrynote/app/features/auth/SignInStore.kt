package com.memrynote.app.features.auth

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryAuthState
import com.memrynote.app.features.unlock.AccountKeyConfirmationStore
import com.memrynote.app.seams.GoogleSignInFailure
import com.memrynote.app.seams.GoogleSignInFailureKind
import com.memrynote.app.seams.GoogleSignInFlow
import com.memrynote.app.seams.GoogleSignInOutcome
import com.memrynote.core.AuthProvider
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.AuthState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

@Suppress("TooManyFunctions", "LongParameterList")
class SignInStore(
    private val session: AuthSessionInterface,
    private val executor: CoreExecutor,
    private val mapping: ErrorMapping,
    private val errors: ShellErrors,
    initial: AuthState,
    private val google: GoogleSignInFlow?,
    private val telemetry: Telemetry,
    private val scope: CoroutineScope,
    private val keyConfirmation: AccountKeyConfirmationStore? = null,
    private val log: Log = Log.auth
) {
    private val startedExpired: Boolean = initial is AuthState.SessionExpired

    private val _state = MutableStateFlow(initial)
    val state: StateFlow<AuthState> = _state.asStateFlow()

    private val _step = MutableStateFlow(SignInStep.of(initial))
    val step: StateFlow<SignInStep> = _step.asStateFlow()

    private val _rootState = MutableStateFlow(computeRootState(initial))
    val rootState: StateFlow<AuthState> = _rootState.asStateFlow()

    private val _runningAction = MutableStateFlow<SignInAction?>(null)
    val runningAction: StateFlow<SignInAction?> = _runningAction.asStateFlow()

    private val _error = MutableStateFlow<UserFacingError?>(null)
    val error: StateFlow<UserFacingError?> = _error.asStateFlow()

    var email by mutableStateOf("")
    var code by mutableStateOf("")

    var codeRequestsUsed: Int = 0
        private set

    private var requestedAddress: String? = null

    val isWorking: Boolean
        get() = _runningAction.value != null

    val isReconnecting: Boolean
        get() = isReconnectingState(_state.value)

    fun isReconnectingState(authState: AuthState): Boolean = when (authState) {
        is AuthState.AwaitingOtp,
        is AuthState.AwaitingProviderToken,
        is AuthState.SetupPending,
        is AuthState.SetupExpired -> startedExpired

        is AuthState.SignedOut,
        is AuthState.Registered,
        is AuthState.Refreshing,
        is AuthState.SessionExpired,
        is AuthState.Revoked -> false
    }

    fun visibleErrorCode(): String? {
        val current = _error.value ?: return null
        return if (current.code == mapping.unrecognised.code) current.code.text else null
    }

    fun isEnabled(action: SignInAction): Boolean {
        if (isWorking) return false
        return when (action) {
            SignInAction.SEND_CODE -> email.trim().isNotEmpty()

            SignInAction.VERIFY -> code.trim().isNotEmpty()

            SignInAction.RESEND,
            SignInAction.REGISTER_DEVICE,
            SignInAction.RENEW_SETUP,
            SignInAction.SIGN_IN_WITH_GOOGLE,
            SignInAction.ABANDON_PROVIDER_SIGN_IN -> true

            SignInAction.START_OVER -> _state.value is AuthState.Revoked

            SignInAction.CANCEL_RECONNECT -> isReconnecting
        }
    }

    fun run(action: SignInAction): Job = scope.launch { execute(action) }

    internal suspend fun execute(action: SignInAction) {
        when (action) {
            SignInAction.SEND_CODE -> sendCode()
            SignInAction.VERIFY -> verify()
            SignInAction.RESEND -> resend()
            SignInAction.REGISTER_DEVICE -> registerDevice()
            SignInAction.RENEW_SETUP -> renewSetup()
            SignInAction.START_OVER -> startOver()
            SignInAction.CANCEL_RECONNECT -> cancelReconnect()
            SignInAction.SIGN_IN_WITH_GOOGLE -> signInWithGoogle()
            SignInAction.ABANDON_PROVIDER_SIGN_IN -> abandonProviderSignIn()
        }
    }

    private suspend fun sendCode() {
        val address = email.trim()
        if (address.isEmpty()) return
        if (address != requestedAddress) {
            requestedAddress = address
            codeRequestsUsed = 0
        }
        if (!spendCodeRequest()) return
        perform(SignInAction.SEND_CODE) { current ->
            executor.await { current.requestEmailCode(address) }
        }
    }

    private suspend fun resend() {
        if (!spendCodeRequest()) return
        perform(SignInAction.RESEND) { current ->
            executor.await { current.resendEmailCode() }
        }
    }

    private fun spendCodeRequest(): Boolean {
        if (codeRequestsUsed >= MAX_CODE_REQUESTS) {
            record(errors.codeRequestsSpent)
            return false
        }
        codeRequestsUsed += 1
        return true
    }

    private suspend fun verify() {
        val digits = code.filter(Char::isDigit)
        if (digits.length != CODE_LENGTH) {
            record(errors.codeNotSixDigits)
            return
        }
        val ok =
            perform(SignInAction.VERIFY) { current ->
                executor.await { current.verifyEmailCode(digits) }
            }
        if (ok) {
            code = ""
            registerIfPending()
        } else if (_error.value?.code != RATE_LIMITED_CODE) {
            code = ""
        }
    }

    private suspend fun registerIfPending() {
        if (_state.value is AuthState.SetupPending) {
            registerDevice()
        }
    }

    private suspend fun registerDevice() {
        perform(SignInAction.REGISTER_DEVICE) { current ->
            executor.await { current.registerDevice() }
            // Offline billing must not authorize this registration with the previous session's key.
            keyConfirmation?.clearForRegistration()
        }
    }

    private suspend fun renewSetup() {
        val ok =
            perform(SignInAction.RENEW_SETUP) { current ->
                executor.await { current.renewSetupToken() }
            }
        if (ok) {
            registerIfPending()
        }
    }

    private suspend fun startOver() {
        if (_state.value !is AuthState.Revoked) return
        perform(SignInAction.START_OVER) { current ->
            executor.await { current.signOut() }
        }
        code = ""
    }

    private suspend fun cancelReconnect() {
        if (!isReconnecting) return
        code = ""
        val currentState = _state.value
        perform(SignInAction.CANCEL_RECONNECT) { current ->
            executor.run {
                when (currentState) {
                    is AuthState.AwaitingProviderToken -> current.abandonProviderSignIn()

                    is AuthState.SetupPending,
                    is AuthState.SetupExpired -> current.abandonSetup()

                    is AuthState.AwaitingOtp,
                    is AuthState.SignedOut,
                    is AuthState.Registered,
                    is AuthState.Refreshing,
                    is AuthState.SessionExpired,
                    is AuthState.Revoked -> current.abandonEmailSignIn()
                }
            }
        }
    }

    private suspend fun signInWithGoogle() {
        if (isWorking) return
        _runningAction.value = SignInAction.SIGN_IN_WITH_GOOGLE
        _error.value = null
        val signedIn =
            try {
                runGoogleSignIn()
            } catch (cancelled: CancellationException) {
                _runningAction.value = null
                throw cancelled
            }
        readState()
        _runningAction.value = null
        if (signedIn) {
            registerIfPending()
        }
    }

    private suspend fun runGoogleSignIn(): Boolean {
        val flow = google
        val outcome =
            if (flow == null) {
                record(errors.googleSignInFailure(GoogleSignInFailureKind.NOT_CONFIGURED))
                null
            } else if (!beginGoogleAttempt()) {
                null
            } else {
                requestGoogleOutcome(flow)
            }
        return when (outcome) {
            null -> false

            GoogleSignInOutcome.Cancelled -> {
                abandon()
                false
            }

            is GoogleSignInOutcome.IdToken -> completeGoogleToken(outcome.token)
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun beginGoogleAttempt(): Boolean = try {
        setState(executor.run { session.beginProviderSignIn(AuthProvider.GOOGLE) })
        true
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (t: Throwable) {
        record(mapping.userFacing(t))
        false
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun requestGoogleOutcome(flow: GoogleSignInFlow): GoogleSignInOutcome? = try {
        flow.signIn()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (failure: GoogleSignInFailure) {
        record(errors.googleSignInFailure(failure.kind))
        abandon()
        null
    } catch (t: Throwable) {
        record(mapping.userFacing(t))
        abandon()
        null
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun completeGoogleToken(idToken: String): Boolean = try {
        executor.await { session.completeProviderSignIn(idToken) }
        true
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (t: Throwable) {
        record(mapping.userFacing(t))
        false
    }

    private suspend fun abandonProviderSignIn() {
        perform(SignInAction.ABANDON_PROVIDER_SIGN_IN) { current ->
            executor.run { current.abandonProviderSignIn() }
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun abandon() {
        try {
            setState(executor.run { session.abandonProviderSignIn() })
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (t: Throwable) {
            log.error("a provider sign-in could not be abandoned", LogDetail.Code(mapping.userFacing(t).code))
            readState()
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun perform(action: SignInAction, work: suspend (AuthSessionInterface) -> Unit): Boolean {
        if (isWorking) return false
        _runningAction.value = action
        _error.value = null
        var succeeded = true
        try {
            work(session)
        } catch (cancelled: CancellationException) {
            _runningAction.value = null
            throw cancelled
        } catch (t: Throwable) {
            succeeded = false
            record(mapping.userFacing(t))
        }
        readState()
        _runningAction.value = null
        return succeeded
    }

    private suspend fun readState() {
        try {
            setState(executor.run { session.state() })
        } catch (cancelled: CancellationException) {
            log.debug("auth state read did not complete")
            throw cancelled
        }
    }

    private fun setState(next: AuthState) {
        _state.value = next
        _step.value = SignInStep.of(next)
        _rootState.value = computeRootState(next)
        val reported = TelemetryAuthState.from(next)
        scope.launch { telemetry.setAuthState(reported) }
    }

    private fun computeRootState(authState: AuthState): AuthState =
        if (isReconnectingState(authState)) AuthState.SessionExpired else authState

    private fun record(mapped: UserFacingError) {
        log.error("sign-in step failed", LogDetail.Code(mapped.code))
        _error.value = if (mapped.isUserVisible) mapped else null
    }

    companion object {
        const val MAX_CODE_REQUESTS = 3
        const val CODE_LENGTH = 6
        private val RATE_LIMITED_CODE = ErrorCode("api.rateLimited")
    }
}
