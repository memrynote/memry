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
import com.memrynote.app.features.unlock.AccountKeyConfirmationStore
import com.memrynote.app.features.unlock.UnlockFlow
import com.memrynote.app.features.vaults.PrivateVaults
import com.memrynote.app.seams.GoogleSignInFlow
import com.memrynote.core.AuthSession
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.AuthState
import com.memrynote.core.ConnectionProposal
import com.memrynote.core.DeviceDescriptor
import com.memrynote.core.DeviceLinkInterface
import com.memrynote.core.ProbedServer
import com.memrynote.core.ServerIdentity
import com.memrynote.core.TelemetryDelivery
import com.memrynote.core.VaultSummary
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

sealed interface AuthPhase {
    data object Starting : AuthPhase

    class Private(val server: ServerIdentity, val account: PrivateAccount?) : AuthPhase

    data class Ready(val signIn: SignInStore) : AuthPhase

    data class Unavailable(val error: UserFacingError) : AuthPhase
}

@Suppress("LongParameterList", "TooManyFunctions")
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
    private val createUnlockFlow: ((AuthSessionInterface, DeviceLinkInterface?) -> UnlockFlow)? = null,
    private val privateFactory: ((DeviceDescriptor) -> PrivateServer)? = null,
    private val privateVaults: PrivateVaults? = null,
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
        privateFactory = app.privateServer,
        privateVaults = PrivateVaults(app),
        executor = app.executor,
        errorMapping = app.errorMapping,
        shellErrors = app.shellErrors,
        telemetry = app.telemetry,
        scope = app.scope,
        google = google,
        awaitPrefsLoaded = { app.prefs.loaded.await() },
        clearKeyConfirmation = { app.keyConfirmation.clear() },
        createUnlockFlow = { currentSession, currentLink ->
            UnlockFlow.create(
                session = currentSession,
                deviceLink = currentLink,
                secureStore = app.secureStore,
                keyConfirmation = app.keyConfirmation,
                scanner = app.qrScanner,
                executor = app.executor,
                mapping = app.errorMapping,
                parentScope = app.scope
            )
        }
    )

    private val beginMutex = Mutex()
    private var privateServer: PrivateServer? = null

    @Volatile
    internal var allowsCloud = false
        private set

    internal suspend fun withCloudAction(action: suspend () -> Unit) {
        beginMutex.withLock {
            if (!allowsCloud && _phase.value !is AuthPhase.Starting) return
            if (server()?.selection() == null) action()
        }
    }

    private suspend fun server(): PrivateServer? {
        val factory = privateFactory ?: return null
        return privateServer ?: run {
            val device = buildDevice()
            executor.run { factory(device) }.also { privateServer = it }
        }
    }

    internal suspend fun propose(input: String): ConnectionProposal =
        beginMutex.withLock { checkNotNull(server()).propose(input) }

    internal suspend fun probe(proposal: ConnectionProposal): ProbedServer =
        beginMutex.withLock { checkNotNull(server()).probe(proposal) }

    internal suspend fun cancelProposal() {
        privateServer?.cancel()
    }

    internal suspend fun confirm(probe: ProbedServer, consoleId: String) = beginMutex.withLock {
        val target = checkNotNull(server())
        check(target.selection() == null)
        val ready = checkNotNull(_phase.value as? AuthPhase.Ready)
        check(!ready.signIn.isWorking && ready.signIn.state.value is AuthState.SignedOut)
        switching {
            val account = target.confirm(probe, consoleId)
            _phase.value = AuthPhase.Private(account.server, account)
        }
    }

    internal suspend fun disconnect() = beginMutex.withLock {
        val target = checkNotNull(server())
        switching { target.disconnect().also { startConfigured() } }
    }

    internal suspend fun openPrivateVault(summary: VaultSummary) = beginMutex.withLock {
        val phase = _phase.value as AuthPhase.Private
        checkNotNull(privateVaults).open(checkNotNull(privateServer), phase, summary, restoring = false)
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun <T> switching(change: suspend () -> T): T = withContext(NonCancellable) {
        try {
            retire()
            change()
        } catch (error: Exception) {
            _phase.value = AuthPhase.Unavailable(errorMapping.userFacing(error))
            throw error
        }
    }

    private suspend fun retire() {
        allowsCloud = false
        _phase.value = AuthPhase.Starting
        signInStateJob?.cancel()
        signInLifetime.cancel()
        telemetry.attach(null)
        closeUnlockFlow()
        googleFlow = null
        val previous = graph
        graph = null
        coreSession = null
        session = null
        privateVaults?.retire()
        executor.run {
            previous?.deviceLink?.close()
            previous?.session?.close()
        }
    }

    private val _phase = MutableStateFlow<AuthPhase>(AuthPhase.Starting)
    val phase: StateFlow<AuthPhase> = _phase.asStateFlow()

    private val _unlock = MutableStateFlow<UnlockFlow?>(null)
    val unlock: StateFlow<UnlockFlow?> = _unlock.asStateFlow()

    var session: AuthSessionInterface? = null
        private set

    var coreSession: AuthSession? = null
        private set

    @Volatile
    var graph: AuthGraph? = null
        private set

    private var signInLifetime = SupervisorJob(scope.coroutineContext[Job])
    private var googleFlow: GoogleSignInFlow? = null
    private var signInStateJob: Job? = null

    suspend fun begin() {
        beginMutex.withLock {
            if (_phase.value !is AuthPhase.Starting) return
            awaitPrefsLoaded()
            startConfigured()
        }
    }

    private suspend fun startConfigured() {
        when (val choice = resolveEnvironment()) {
            is SyncEnvironmentChoice.Misconfigured -> {
                val mapped = shellErrors.syncEnvironmentFault(choice.fault)
                log.fault("this build has no usable sync environment", LogDetail.Code(mapped.code))
                _phase.value = AuthPhase.Unavailable(mapped)
            }

            is SyncEnvironmentChoice.Resolved -> start(choice.env)
        }
    }

    fun onForeground() {
        _unlock.value?.onForeground()
        val phase = _phase.value
        if (phase is AuthPhase.Unavailable) {
            scope.launch {
                beginMutex.withLock {
                    if (_phase.value === phase) startConfigured()
                }
            }
        } else {
            retryOffline()
        }
    }

    @Suppress("TooGenericExceptionCaught")
    internal fun retryOffline() {
        val phase = _phase.value as? AuthPhase.Private ?: return
        scope.launch {
            beginMutex.withLock {
                if (_phase.value !== phase) return@withLock
                val target = checkNotNull(privateServer)
                try {
                    val previous = phase.account
                    if (previous != null) {
                        val state = executor.run { previous.session.state() }
                        if (previous.state == state) return@withLock
                        if (state is AuthState.Revoked || state is AuthState.SignedOut) {
                            privateVaults?.retire()
                            _phase.value = AuthPhase.Private(phase.server, previous.withState(state))
                            return@withLock
                        }
                    }
                    val account = target.restore(phase.server) ?: return@withLock
                    val online = AuthPhase.Private(phase.server, account)
                    if (account.state is AuthState.Registered) {
                        privateVaults?.reopen(target, online)
                    } else {
                        privateVaults?.retire()
                    }
                    _phase.value = online
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    privateVaults?.retire()
                    _phase.value = AuthPhase.Unavailable(errorMapping.userFacing(error))
                }
            }
        }
    }

    fun publish(state: AuthState) {
        val currentSession = session ?: return
        val reported = TelemetryAuthState.from(state)
        scope.launch { telemetry.setAuthState(reported) }
        val signIn =
            SignInStore(
                session = currentSession,
                executor = executor,
                mapping = errorMapping,
                errors = shellErrors,
                initial = state,
                google = googleFlow,
                telemetry = telemetry,
                scope = CoroutineScope(scope.coroutineContext + signInLifetime)
            )
        _phase.value = AuthPhase.Ready(signIn)
        watchSignInState(signIn, currentSession)
    }

    private fun watchSignInState(signIn: SignInStore, currentSession: AuthSessionInterface) {
        signInStateJob?.cancel()
        handleAuthState(signIn.state.value, currentSession)
        signInStateJob =
            scope.launch {
                signIn.state.collect { nextState ->
                    handleAuthState(nextState, currentSession)
                }
            }
    }

    private fun handleAuthState(state: AuthState, currentSession: AuthSessionInterface) {
        if (state is AuthState.Registered) {
            if (_unlock.value == null) {
                val factory = createUnlockFlow ?: return
                val created = factory(currentSession, graph?.deviceLink)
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

    private fun closeUnlockFlow() {
        val existing = _unlock.value ?: return
        _unlock.value = null
        existing.close()
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun start(env: SyncEnvironment) {
        try {
            allowsCloud = false
            val target = server()
            val selected = target?.selection()
            if (selected != null) {
                val account = target.restore(selected)
                val phase = AuthPhase.Private(selected, account)
                _phase.value = phase
                if (account == null || account.state is AuthState.Registered ||
                    account.state is AuthState.SessionExpired
                ) {
                    privateVaults?.reopen(target, phase)
                }
                return
            }
            if (!signInLifetime.isActive) signInLifetime = SupervisorJob(scope.coroutineContext[Job])
            val device = buildDevice()
            val built = graph ?: executor.run { buildGraph(env, device) }
            graph = built
            coreSession = built.session
            session = built.session
            telemetry.attach(
                TelemetrySending { batch ->
                    if (allowsCloud && graph === built) {
                        executor.await { built.session.sendTelemetry(batch) }
                    } else {
                        TelemetryDelivery.RETRY_LATER
                    }
                }
            )
            val state = executor.run { built.session.restore() }
            log.notice("auth session constructed")
            allowsCloud = true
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
