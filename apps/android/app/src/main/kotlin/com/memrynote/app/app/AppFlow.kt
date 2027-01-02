package com.memrynote.app.app

import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryEventName
import com.memrynote.app.core.telemetry.TelemetryResult
import com.memrynote.app.core.telemetry.TelemetrySurface
import com.memrynote.app.features.auth.AuthPhase
import com.memrynote.app.features.auth.SignInAction
import com.memrynote.app.features.auth.SignInStore
import com.memrynote.app.features.unlock.EncryptionGateState
import com.memrynote.app.features.unlock.UnlockFlow
import com.memrynote.app.features.unlock.UnlockPhase
import com.memrynote.app.features.unlock.hasPendingRecovery
import com.memrynote.app.features.vaults.AppVaultStoreFactory
import com.memrynote.app.features.vaults.LocalVaultStore
import com.memrynote.app.features.vaults.OpenVaultHost
import com.memrynote.app.features.vaults.VaultSelectionPhase
import com.memrynote.app.features.vaults.VaultSelectionStore
import com.memrynote.app.features.vaults.VaultStoreFactory
import com.memrynote.core.AuthState
import com.memrynote.core.Reachable
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch

sealed interface EntryRoute {
    data object Welcome : EntryRoute

    data object Choice : EntryRoute

    data class SignIn(val canGoBack: Boolean) : EntryRoute

    data class Local(val vaultId: String) : EntryRoute

    companion object {
        fun decide(state: AuthState, welcomeSeen: Boolean, wantsSignIn: Boolean, localVaultId: String?): EntryRoute =
            when {
                state !is AuthState.SignedOut -> SignIn(canGoBack = false)
                wantsSignIn -> SignIn(canGoBack = true)
                localVaultId != null -> Local(localVaultId)
                welcomeSeen -> Choice
                else -> Welcome
            }
    }
}

@Suppress("LongParameterList", "TooManyFunctions")
class AppFlow internal constructor(
    private val authPhase: StateFlow<AuthPhase>,
    private val unlockFlow: StateFlow<UnlockFlow?>,
    private val prefs: DevicePrefs,
    private val localVaultStore: LocalVaultStore,
    private val telemetry: Telemetry,
    private val openVaultHost: OpenVaultHost,
    private val vaultFactory: VaultStoreFactory,
    private val recoveryPending: suspend () -> Boolean,
    private val reachability: StateFlow<Reachable>? = null,
    parentScope: CoroutineScope
) {
    constructor(app: AppGraph) : this(
        authPhase = app.authStartup.phase,
        unlockFlow = app.authStartup.unlock,
        prefs = app.prefs,
        localVaultStore = app.localVaultStore,
        telemetry = app.telemetry,
        openVaultHost = app,
        vaultFactory = AppVaultStoreFactory(app),
        recoveryPending = { app.executor.run { app.secureStore.hasPendingRecovery() } },
        reachability = app.reachability.state,
        parentScope = app.scope
    )

    private val flowScope =
        CoroutineScope(
            SupervisorJob(parentScope.coroutineContext[Job]) + Dispatchers.Main.immediate
        )

    private val _welcomeSeen = MutableStateFlow(prefs.get(DevicePrefs.Keys.onboardingWelcomeSeen) == true)
    val welcomeSeen: StateFlow<Boolean> = _welcomeSeen.asStateFlow()

    private val _wantsSignIn = MutableStateFlow(false)
    val wantsSignIn: StateFlow<Boolean> = _wantsSignIn.asStateFlow()

    val localVaultId: StateFlow<String?> = localVaultStore.idFlow

    private val _reconnecting = MutableStateFlow(false)
    val reconnecting: StateFlow<Boolean> = _reconnecting.asStateFlow()

    private val _plansRequested = MutableStateFlow(false)
    val plansRequested: StateFlow<Boolean> = _plansRequested.asStateFlow()

    private val _accountVaults = MutableStateFlow<VaultSelectionStore?>(null)
    val accountVaults: StateFlow<VaultSelectionStore?> = _accountVaults.asStateFlow()

    private val _localVaults = MutableStateFlow<VaultSelectionStore?>(null)
    val localVaults: StateFlow<VaultSelectionStore?> = _localVaults.asStateFlow()

    private var accountVaultsGate: EncryptionGateState? = null
    private var started = false
    private var signInWatchJob: Job? = null
    private var unlockPhaseWatchJob: Job? = null
    private var latestRootState: AuthState? = null
    private var latestUnlockPhase: UnlockPhase? = null
    private var previousReachable: Reachable? = null

    fun start() {
        if (started) return
        started = true
        flowScope.launch {
            authPhase.collect { phase ->
                handleAuthPhase(phase)
            }
        }
        flowScope.launch {
            unlockFlow.collect { unlock ->
                watchUnlockFlow(unlock)
            }
        }
        if (reachability != null) {
            flowScope.launch {
                reachability.collect { next ->
                    val prev = previousReachable
                    previousReachable = next
                    if (prev == Reachable.OFFLINE && next != Reachable.OFFLINE) {
                        unlockFlow.value?.onNetworkRestored()
                        _accountVaults.value?.requestRegistryRecheck()
                    }
                }
            }
        }
    }

    fun reloadPrefs() {
        _welcomeSeen.value = prefs.get(DevicePrefs.Keys.onboardingWelcomeSeen) == true
        localVaultStore.reload()
    }

    fun onForeground() {
        _accountVaults.value?.requestRegistryRecheck()
    }

    fun onSyncPassSucceeded() {
        _accountVaults.value?.requestRegistryRecheck()
    }

    fun trackOnboardingStarted() {
        telemetry.track(
            name = TelemetryEventName.ONBOARDING_STARTED,
            surface = TelemetrySurface.ONBOARDING,
            action = "wizard"
        )
    }

    fun finishWelcome() {
        prefs.set(DevicePrefs.Keys.onboardingWelcomeSeen, true)
        _welcomeSeen.value = true
    }

    fun signInFromWelcome() {
        prefs.set(DevicePrefs.Keys.onboardingWelcomeSeen, true)
        _welcomeSeen.value = true
        _wantsSignIn.value = true
        telemetry.track(
            name = TelemetryEventName.ONBOARDING_COMPLETED,
            surface = TelemetrySurface.ONBOARDING,
            action = "returning",
            result = TelemetryResult.SUCCESS
        )
    }

    fun startLocal() {
        localVaultStore.create()
        telemetry.track(
            name = TelemetryEventName.ONBOARDING_COMPLETED,
            surface = TelemetrySurface.ONBOARDING,
            action = "new",
            result = TelemetryResult.SUCCESS
        )
    }

    fun startSync() {
        _wantsSignIn.value = true
        telemetry.track(
            name = TelemetryEventName.ONBOARDING_COMPLETED,
            surface = TelemetrySurface.ONBOARDING,
            action = "returning",
            result = TelemetryResult.SUCCESS
        )
    }

    fun startSignIn() {
        _wantsSignIn.value = true
    }

    fun cancelSignIn() {
        _wantsSignIn.value = false
    }

    fun openReconnect() {
        _reconnecting.value = true
    }

    fun dismissReconnect(signIn: SignInStore) {
        _reconnecting.value = false
        if (signIn.isReconnecting) {
            signIn.run(SignInAction.CANCEL_RECONNECT)
        }
    }

    fun requestPlans() {
        _plansRequested.value = true
    }

    fun dismissPlans() {
        _plansRequested.value = false
    }

    fun ensureLocalVaults() {
        if (_localVaults.value == null && localVaultId.value != null) {
            _localVaults.value = vaultFactory.localSelection()
        }
    }

    private fun handleAuthPhase(phase: AuthPhase) {
        signInWatchJob?.cancel()
        signInWatchJob = null
        when (phase) {
            AuthPhase.Starting,
            is AuthPhase.Unavailable -> Unit

            is AuthPhase.Ready -> {
                reloadPrefs()
                signInWatchJob =
                    flowScope.launch {
                        phase.signIn.rootState.collect { rootState ->
                            handleRootState(rootState)
                        }
                    }
            }
        }
    }

    private fun watchUnlockFlow(unlock: UnlockFlow?) {
        unlockPhaseWatchJob?.cancel()
        unlockPhaseWatchJob = null
        latestUnlockPhase = null
        if (unlock == null) {
            if (latestRootState is AuthState.Registered) {
                clearAccountVaults()
            }
            return
        }
        unlockPhaseWatchJob =
            flowScope.launch {
                var opened: String? = null
                val created = unlock.resetNotice?.createdVault ?: flowOf(null)
                unlock.phase.combine(created, ::Pair).collect { (phase, fresh) ->
                    latestUnlockPhase = phase
                    val preferred = fresh?.takeIf { it != opened && phase is UnlockPhase.Vaults && phase.allowsSync }
                    if (preferred != null) clearAccountVaults()
                    reconcileRegisteredPresentation(phase, preferred)
                    if (preferred != null && _accountVaults.value != null) opened = preferred
                }
            }
    }

    private suspend fun handleRootState(rootState: AuthState) {
        val previousRoot = latestRootState
        latestRootState = rootState
        when (rootState) {
            is AuthState.Registered -> {
                _reconnecting.value = false
                prefs.set(DevicePrefs.Keys.accountEverSignedIn, true)
                _wantsSignIn.value = false
                closeLocalVaults()
                latestUnlockPhase?.let { reconcileRegisteredPresentation(it) }
            }

            is AuthState.SessionExpired -> {
                handleSessionExpired()
            }

            is AuthState.SignedOut,
            is AuthState.Revoked,
            is AuthState.AwaitingOtp,
            is AuthState.AwaitingProviderToken,
            is AuthState.SetupPending,
            is AuthState.SetupExpired,
            is AuthState.Refreshing -> {
                val everSignedIn = prefs.get(DevicePrefs.Keys.accountEverSignedIn) == true
                if (everSignedIn && localVaultId.value == null) {
                    _wantsSignIn.value = true
                }
                if (rootState is AuthState.Revoked || rootState is AuthState.SignedOut) {
                    _reconnecting.value = false
                }
                if (previousRoot != null || rootState is AuthState.Revoked) clearAccountVaults()
            }
        }
    }

    private suspend fun handleSessionExpired() {
        if (recoveryPending()) return clearAccountVaults()
        if (latestRootState !is AuthState.SessionExpired) return
        accountVaultsGate = null
        val existing = _accountVaults.value
        if (existing != null) {
            existing.pauseSync()
        } else {
            val reopened = vaultFactory.accountSelection(AuthState.SessionExpired)
            if (latestRootState !is AuthState.SessionExpired) {
                reopened?.close()
            } else if (reopened != null) {
                reopened.pauseSync()
                _accountVaults.value = reopened
            } else {
                if (localVaultId.value != null) {
                    val localOnly = vaultFactory.localSelection()
                    localOnly.pauseSync()
                    _accountVaults.value = localOnly
                }
            }
        }
    }

    private suspend fun reconcileRegisteredPresentation(phase: UnlockPhase, preferred: String? = null) {
        if (latestRootState !is AuthState.Registered) return
        when (phase) {
            UnlockPhase.Checking -> if (_accountVaults.value != null) clearAccountVaults()

            is UnlockPhase.Setup,
            is UnlockPhase.Unlock -> clearAccountVaults()

            is UnlockPhase.Vaults -> switchAccountVaults(phase, preferred)
        }
    }

    private suspend fun switchAccountVaults(phase: UnlockPhase.Vaults, preferred: String?) {
        if (phase.gateState is EncryptionGateState.Held) return clearAccountVaults()
        if (_accountVaults.value != null && accountVaultsGate == phase.gateState) return
        val created =
            if (phase.allowsSync) {
                vaultFactory.accountSelection(AuthState.Registered)
            } else {
                vaultFactory.signedInLocalSelection(
                    AuthState.Registered,
                    preferCachedVault = phase.gateState is EncryptionGateState.OfflineConfirmed
                )
            }
        if (preferred != null) created?.load(preferred)
        if (latestRootState !is AuthState.Registered || latestUnlockPhase != phase) {
            created?.close()
        } else {
            val previous = _accountVaults.value
            _accountVaults.value = created
            accountVaultsGate = if (created != null) phase.gateState else null
            previous?.close()
        }
    }

    private fun clearAccountVaults() {
        val previous = _accountVaults.value
        _accountVaults.value = null
        accountVaultsGate = null
        previous?.close()
        if (_localVaults.value == null) {
            openVaultHost.closeVaultGraph()
        }
    }

    private fun closeLocalVaults() {
        val previous = _localVaults.value
        _localVaults.value = null
        previous?.close()
    }

    companion object {
        fun shownVaults(
            vaults: VaultSelectionStore?,
            phase: VaultSelectionPhase?,
            rootState: AuthState
        ): VaultSelectionStore? = when {
            rootState is AuthState.Registered -> vaults
            rootState !is AuthState.SessionExpired || vaults == null -> null
            else -> shownExpiredVaults(vaults, phase)
        }

        private fun shownExpiredVaults(vaults: VaultSelectionStore, phase: VaultSelectionPhase?): VaultSelectionStore? =
            when (phase) {
                VaultSelectionPhase.Loading,
                is VaultSelectionPhase.Opening,
                is VaultSelectionPhase.Opened,
                is VaultSelectionPhase.FailedToOpen -> vaults

                null,
                is VaultSelectionPhase.Choosing,
                VaultSelectionPhase.Empty,
                is VaultSelectionPhase.Unreadable,
                VaultSelectionPhase.Offline -> null
            }
    }
}
