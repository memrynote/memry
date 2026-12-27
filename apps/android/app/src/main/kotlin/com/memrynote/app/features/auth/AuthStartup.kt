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
import com.memrynote.app.seams.GoogleSignInFlow
import com.memrynote.core.AuthSession
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.AuthState
import com.memrynote.core.DeviceDescriptor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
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
    private val deviceNoun: String,
    private val google: () -> GoogleSignInFlow?,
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
        deviceNoun = app.thisDevice.noun,
        google = google
    )

    private val beginMutex = Mutex()
    private val _phase = MutableStateFlow<AuthPhase>(AuthPhase.Starting)
    val phase: StateFlow<AuthPhase> = _phase.asStateFlow()

    var session: AuthSessionInterface? = null
        private set

    var coreSession: AuthSession? = null
        private set

    var graph: AuthGraph? = null
        private set

    private var googleFlow: GoogleSignInFlow? = null

    suspend fun begin() {
        beginMutex.withLock {
            if (_phase.value !is AuthPhase.Starting) return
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

    fun publish(state: AuthState) {
        val currentSession = session ?: return
        val reported = TelemetryAuthState.from(state)
        scope.launch { telemetry.setAuthState(reported) }
        _phase.value =
            AuthPhase.Ready(
                SignInStore(
                    session = currentSession,
                    executor = executor,
                    mapping = errorMapping,
                    errors = shellErrors,
                    initial = state,
                    google = googleFlow,
                    telemetry = telemetry,
                    scope = scope,
                    deviceNoun = deviceNoun
                )
            )
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun start(env: SyncEnvironment) {
        try {
            val device = buildDevice()
            val built = executor.run { buildGraph(env, device) }
            graph = built
            coreSession = built.session
            session = built.session
            telemetry.attach(
                TelemetrySending { batch ->
                    executor.await { built.session.sendTelemetry(batch) }
                }
            )
            val state = executor.run { built.session.restore() }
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
