package com.memrynote.app.features.auth

import com.memrynote.app.BuildConfig
import com.memrynote.app.app.AppGraph
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryAuthState
import com.memrynote.app.core.telemetry.TelemetrySending
import com.memrynote.app.features.unlock.UnlockFlow
import com.memrynote.app.seams.GoogleSignInFlow
import com.memrynote.core.ApiException
import com.memrynote.core.AuthSession
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.AuthState
import com.memrynote.core.BillingStatus
import com.memrynote.core.DeviceDescriptor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

sealed interface AuthPhase {
    data object Starting : AuthPhase

    data class Ready(val signIn: SignInStore) : AuthPhase

    data class Unavailable(val error: UserFacingError) : AuthPhase
}

@Suppress("LongParameterList")
class AuthStartup internal constructor(
    private val resolveEnvironment: () -> SyncEnvironmentChoice,
    private val buildDevice: () -> DeviceDescriptor,
    private val buildGraph: (SyncEnvironment, DeviceDescriptor) -> AuthGraph,
    private val executor: CoreExecutor,
    private val errorMapping: ErrorMapping,
    private val shellErrors: ShellErrors,
    private val telemetry: Telemetry,
    private val scope: CoroutineScope,
    private val google: () -> GoogleSignInFlow?,
    private val awaitPrefsLoaded: suspend () -> Unit = {},
    private val clearKeyConfirmation: () -> Unit = {},
    private val createUnlockFlow: ((AuthGraph, suspend () -> BillingStatus) -> UnlockFlow)? = null,
    private val log: Log = Log.app
) {
    constructor(app: AppGraph, google: () -> GoogleSignInFlow?) : this(
        resolveEnvironment = {
            SyncEnvironmentResolver.resolve(
                configuredName = app.syncEnvironmentName,
                override = app.syncEnvironmentOverride,
                isDebugBuild = BuildConfig.DEBUG
            )
        },
        buildDevice = { AuthComposition.device(BuildConfig.VERSION_NAME, app.thisDevice) },
        buildGraph = { env, device -> AuthComposition.makeGraph(env, device, app) },
        executor = app.executor,
        errorMapping = app.errorMapping,
        shellErrors = app.shellErrors,
        telemetry = app.telemetry,
        scope = app.scope,
        google = google,
        awaitPrefsLoaded = { app.prefs.loaded.await() },
        clearKeyConfirmation = { app.keyConfirmation.clear() },
        createUnlockFlow = { graph, fetchBilling ->
            UnlockFlow.create(
                session = graph.session,
                deviceLink = graph.deviceLink,
                fetchBilling = fetchBilling,
                secureStore = graph.secureStore,
                keyConfirmation = app.keyConfirmation,
                scanner = app.qrScanner,
                executor = app.executor,
                mapping = app.errorMapping,
                parentScope = app.scope
            )
        }
    )

    private val beginMutex = Mutex()
    private val _phase = MutableStateFlow<AuthPhase>(AuthPhase.Starting)
    val phase: StateFlow<AuthPhase> = _phase.asStateFlow()

    private val _unlock = MutableStateFlow<UnlockFlow?>(null)
    val unlock: StateFlow<UnlockFlow?> = _unlock.asStateFlow()

    var session: AuthSessionInterface? = null
        private set

    var coreSession: AuthSession? = null
        private set

    var graph: AuthGraph? = null
        private set

    private var googleFlow: GoogleSignInFlow? = null
    private var signInStateJob: Job? = null

    suspend fun begin() {
        beginMutex.withLock {
            if (_phase.value !is AuthPhase.Starting) return
            awaitPrefsLoaded()
            when (val choice = resolveEnvironment()) {
                is SyncEnvironmentChoice.Misconfigured -> {
                    val mapped = shellErrors.syncEnvironmentFault(choice.fault)
                    log.fault("this build has no usable sync environment", LogDetail.Code(mapped.code))
                    _phase.value = AuthPhase.Unavailable(mapped)
                }

                is SyncEnvironmentChoice.Resolved -> start(choice.env)
            }
        }
    }

    fun onForeground() {
        _unlock.value?.onForeground()
    }

    fun publish(state: AuthState) {
        val currentGraph = graph ?: return
        val reported = TelemetryAuthState.from(state)
        scope.launch { telemetry.setAuthState(reported) }
        val signIn =
            SignInStore(
                session = currentGraph.session,
                executor = executor,
                mapping = errorMapping,
                errors = shellErrors,
                initial = state,
                google = googleFlow,
                telemetry = telemetry,
                scope = scope
            )
        _phase.value = AuthPhase.Ready(signIn)
        watchSignInState(signIn, currentGraph)
    }

    private fun watchSignInState(signIn: SignInStore, currentGraph: AuthGraph) {
        signInStateJob?.cancel()
        handleAuthState(signIn.state.value, currentGraph)
        signInStateJob =
            scope.launch {
                signIn.state.collect { nextState ->
                    handleAuthState(nextState, currentGraph)
                }
            }
    }

    private fun handleAuthState(state: AuthState, currentGraph: AuthGraph) {
        if (state is AuthState.Registered) {
            if (_unlock.value == null) {
                val factory = createUnlockFlow ?: return
                val created = factory(currentGraph) { fetchBilling(currentGraph.session) }
                _unlock.value = created
                created.start()
            }
            return
        }
        closeUnlockFlow()
        if (state is AuthState.SignedOut || state is AuthState.Revoked) {
            clearKeyConfirmation()
        }
    }

    private suspend fun fetchBilling(currentSession: AuthSessionInterface): BillingStatus = try {
        executor.await { currentSession.billing() }
    } catch (revoked: ApiException.DeviceRevoked) {
        reconcileBillingFailure(currentSession, revoked = true)
        throw revoked
    } catch (failure: ApiException) {
        reconcileBillingFailure(currentSession, revoked = false)
        throw failure
    }

    private suspend fun reconcileBillingFailure(currentSession: AuthSessionInterface, revoked: Boolean) {
        currentCoroutineContext().ensureActive()
        val state = executor.run {
            // A refused refresh latches expiry, but either endpoint can report revocation without changing state.
            val current = currentSession.state()
            if (revoked && current is AuthState.Registered) {
                currentSession.markRevoked()
            } else {
                current
            }
        }
        currentCoroutineContext().ensureActive()
        if (state is AuthState.SessionExpired || state is AuthState.Revoked || state is AuthState.SignedOut) {
            publish(state)
        }
    }

    private fun closeUnlockFlow() {
        val existing = _unlock.value ?: return
        _unlock.value = null
        existing.close()
    }

    suspend fun restoredSession(): AuthSession? = beginMutex.withLock {
        val choice = resolveEnvironment() as? SyncEnvironmentChoice.Resolved ?: return@withLock null
        val current = sessionGraph(choice.env).session
        if (_phase.value is AuthPhase.Starting) executor.run { current.restore() }
        current
    }

    private suspend fun sessionGraph(environment: SyncEnvironment): AuthGraph {
        graph?.let { return it }
        val device = buildDevice()
        val built = executor.run { buildGraph(environment, device) }
        graph = built
        coreSession = built.session
        session = built.session
        return built
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun start(env: SyncEnvironment) {
        try {
            val built = sessionGraph(env)
            val state = executor.run { built.session.restore() }
            telemetry.attach(
                TelemetrySending { batch ->
                    executor.await { built.session.sendTelemetry(batch) }
                }
            )
            log.notice("auth session constructed")
            googleFlow = google()
            publish(state)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (t: Throwable) {
            val mapped = errorMapping.userFacing(t)
            log.fault("the auth session could not be constructed or restored", LogDetail.Code(mapped.code))
            _phase.value = AuthPhase.Unavailable(mapped)
        }
    }
}
