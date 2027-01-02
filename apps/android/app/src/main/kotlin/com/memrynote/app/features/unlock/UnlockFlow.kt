package com.memrynote.app.features.unlock

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.seams.QrScanner
import com.memrynote.core.ApiException
import com.memrynote.core.AuthException
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.AuthState
import com.memrynote.core.DeviceLinkInterface
import com.memrynote.core.SecureStore
import java.time.Instant
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

sealed interface UnlockPhase {
    data object Checking : UnlockPhase

    data class Setup(val store: AccountSetupStore) : UnlockPhase

    data class Unlock(val phrase: RecoveryPhraseStore, val link: DeviceLinkingStore?, val canDismiss: Boolean) :
        UnlockPhase

    data class Vaults(val allowsSync: Boolean, val gateState: EncryptionGateState) : UnlockPhase
}

/**
 * Owns the signed-in session's encryption gate and active recovery/linking stores
 * inside [com.memrynote.app.app.AppGraph]. Rotation recreates only composables;
 * leaving `AuthState.Registered` closes this flow and cancels child coroutines.
 */
@Suppress("LongParameterList")
class UnlockFlow internal constructor(
    val gate: EncryptionGateCoordinator,
    private val createSetupStore: (planName: String?) -> AccountSetupStore,
    private val createPhraseStore: () -> RecoveryPhraseStore,
    private val createLinkStore: (CoroutineScope) -> DeviceLinkingStore?,
    private val flowScope: CoroutineScope,
    val resetNotice: CloudResetStore? = null
) : AutoCloseable {
    private val _phase = MutableStateFlow<UnlockPhase>(UnlockPhase.Checking)
    val phase: StateFlow<UnlockPhase> = _phase.asStateFlow()

    private var setupStore: AccountSetupStore? = null
    private var phraseStore: RecoveryPhraseStore? = null
    private var linkStore: DeviceLinkingStore? = null
    private var unlockWatchJob: Job? = null
    private var started = false

    fun start() {
        if (started) return
        started = true
        flowScope.launch {
            gate.presentation.collect { presentation ->
                reconcile(presentation)
            }
        }
        flowScope.launch {
            gate.checkInitial()
        }
    }

    fun onNetworkRestored() {
        if (gate.state is EncryptionGateState.OfflineConfirmed) {
            flowScope.launch { gate.refreshIfNeeded(force = true) }
        }
    }

    fun onForeground() {
        if (phraseStore?.isWorking?.value == true || linkStore?.phase?.value == LinkPhase.FINALIZING) return
        phraseStore?.reset?.checkStatus(CloudResetStore.Check.UNLOCK)
        flowScope.launch {
            gate.refreshIfNeeded()
        }
    }

    override fun close() {
        unlockWatchJob?.cancel()
        unlockWatchJob = null
        linkStore?.close()
        linkStore = null
        phraseStore?.close()
        phraseStore = null
        setupStore?.close()
        setupStore = null
        gate.close()
        flowScope.cancel()
    }

    private fun reconcile(presentation: GatePresentation) {
        when (presentation) {
            GatePresentation.Checking -> {
                clearStores()
                _phase.value = UnlockPhase.Checking
            }

            is GatePresentation.Setup -> {
                clearUnlockStores()
                val activeSetup = setupStore ?: createSetupStore(presentation.planName).also { setupStore = it }
                _phase.value = UnlockPhase.Setup(activeSetup)
            }

            GatePresentation.Unlock -> {
                setupStore?.close()
                setupStore = null
                val activePhrase =
                    phraseStore ?: createPhraseStore().also { created ->
                        phraseStore = created
                        created.reset?.checkStatus(CloudResetStore.Check.UNLOCK)
                        linkStore = createLinkStore(flowScope)
                        watchUnlockCompletion(created, linkStore)
                    }
                _phase.value =
                    UnlockPhase.Unlock(
                        phrase = activePhrase,
                        link = linkStore,
                        canDismiss = gate.state is EncryptionGateState.UnlockNeeded
                    )
            }

            is GatePresentation.Vaults -> {
                clearStores()
                _phase.value =
                    UnlockPhase.Vaults(
                        allowsSync = presentation.allowsSync,
                        gateState = presentation.gateState
                    )
            }
        }
    }

    private fun watchUnlockCompletion(phrase: RecoveryPhraseStore, link: DeviceLinkingStore?) {
        unlockWatchJob?.cancel()
        unlockWatchJob =
            flowScope.launch {
                launch {
                    phrase.isUnlocked.collect { unlocked ->
                        if (unlocked) {
                            gate.markUnlocked()
                        }
                    }
                }
                if (link != null) {
                    launch {
                        link.isLinked.collect { linked ->
                            if (linked) {
                                gate.markUnlocked()
                            }
                        }
                    }
                }
            }
    }

    private fun clearStores() {
        setupStore?.close()
        setupStore = null
        clearUnlockStores()
    }

    private fun clearUnlockStores() {
        unlockWatchJob?.cancel()
        unlockWatchJob = null
        linkStore?.close()
        linkStore = null
        phraseStore?.close()
        phraseStore = null
    }

    companion object {
        @Suppress("LongParameterList")
        private class UnlockDeps(
            val session: AuthSessionInterface,
            val secureStore: SecureStore,
            val keyConfirmation: AccountKeyConfirmationStore,
            val executor: CoreExecutor,
            val mapping: ErrorMapping,
            val scope: CoroutineScope,
            val reconcileFailure: suspend (Throwable) -> Boolean,
            val onRecoveryFailure: suspend () -> Unit,
            val accountEmail: () -> String?,
            val crypto: RecoveryCrypto,
            val clock: () -> Instant,
            val ioDispatcher: CoroutineDispatcher
        )

        @Suppress("LongParameterList")
        fun create(
            session: AuthSessionInterface,
            deviceLink: DeviceLinkInterface?,
            secureStore: SecureStore,
            keyConfirmation: AccountKeyConfirmationStore,
            scanner: QrScanner,
            executor: CoreExecutor,
            mapping: ErrorMapping,
            parentScope: CoroutineScope,
            onSessionEnded: (AuthState) -> Unit,
            crypto: RecoveryCrypto = CoreRecoveryCrypto,
            clock: () -> Instant = { Instant.now() },
            ioDispatcher: CoroutineDispatcher = Dispatchers.IO
        ): UnlockFlow {
            val childScope =
                CoroutineScope(
                    SupervisorJob(parentScope.coroutineContext[Job]) + Dispatchers.Main.immediate
                )
            val reconcileFailure: suspend (Throwable) -> Boolean = { failure ->
                reconcileSessionFailure(session, executor, failure, onSessionEnded)
            }
            val gate =
                EncryptionGateCoordinator(
                    fetchBilling = { executor.await { session.billing() } },
                    retryRecovery = { executor.await { session.retryPendingRecovery() } },
                    reconcileSessionFailure = reconcileFailure,
                    fetchKeyMaterial = { executor.await { session.keyMaterialIfConfigured() } },
                    secureStore = secureStore,
                    keyConfirmation = keyConfirmation,
                    executor = executor,
                    mapping = mapping,
                    scope = childScope,
                    crypto = crypto,
                    clock = clock,
                    ioDispatcher = ioDispatcher
                )
            val deps =
                UnlockDeps(
                    session = session,
                    secureStore = secureStore,
                    keyConfirmation = keyConfirmation,
                    executor = executor,
                    mapping = mapping,
                    scope = childScope,
                    reconcileFailure = reconcileFailure,
                    onRecoveryFailure = { gate.checkRecovery() },
                    accountEmail = { gate.lastBilling.value?.email },
                    crypto = crypto,
                    clock = clock,
                    ioDispatcher = ioDispatcher
                )
            return UnlockFlow(
                gate = gate,
                createSetupStore = createSetupFactory(deps),
                createPhraseStore = createPhraseFactory(deps),
                createLinkStore = createLinkFactory(deviceLink, scanner, deps),
                flowScope = childScope,
                resetNotice = CloudResetStore(session, executor, childScope, reconcileFailure = reconcileFailure)
            )
        }

        private suspend fun reconcileSessionFailure(
            session: AuthSessionInterface,
            executor: CoreExecutor,
            failure: Throwable,
            onSessionEnded: (AuthState) -> Unit
        ): Boolean {
            currentCoroutineContext().ensureActive()
            val state = executor.run {
                // Refresh latches expiry, but billing and refresh can report revocation without changing state.
                val current = session.state()
                val cause = (failure as? AuthException.Api)?.source ?: failure
                val registered = current is AuthState.Registered || current is AuthState.Refreshing
                if (cause is ApiException.DeviceRevoked && registered) {
                    session.markRevoked()
                } else {
                    current
                }
            }
            currentCoroutineContext().ensureActive()
            if (state !is AuthState.SessionExpired && state !is AuthState.Revoked && state !is AuthState.SignedOut) {
                return false
            }
            onSessionEnded(state)
            return true
        }

        private fun createSetupFactory(deps: UnlockDeps): (String?) -> AccountSetupStore {
            val accountSetting = CoreAccountSetting(session = deps.session, executor = deps.executor)
            return { planName ->
                AccountSetupStore(
                    account = accountSetting,
                    secureStore = deps.secureStore,
                    keyConfirmation = deps.keyConfirmation,
                    executor = deps.executor,
                    mapping = deps.mapping,
                    scope = deps.scope,
                    planName = planName,
                    accountEmail = deps.accountEmail,
                    crypto = deps.crypto,
                    ioDispatcher = deps.ioDispatcher
                )
            }
        }

        private fun createPhraseFactory(deps: UnlockDeps): () -> RecoveryPhraseStore {
            val keyMaterialSource = CoreAccountKeyMaterial(session = deps.session, executor = deps.executor)
            return {
                RecoveryPhraseStore(
                    onRecoveryFailure = deps.onRecoveryFailure,
                    reset = CloudResetStore(
                        deps.session,
                        deps.executor,
                        deps.scope,
                        forRecovery = true,
                        reconcileFailure = deps.reconcileFailure
                    ),
                    executor = deps.executor,
                    source = keyMaterialSource,
                    secureStore = deps.secureStore,
                    keyConfirmation = deps.keyConfirmation,
                    mapping = deps.mapping,
                    scope = deps.scope,
                    accountEmail = deps.accountEmail,
                    crypto = deps.crypto,
                    ioDispatcher = deps.ioDispatcher
                )
            }
        }

        private fun createLinkFactory(
            deviceLink: DeviceLinkInterface?,
            scanner: QrScanner,
            deps: UnlockDeps
        ): (CoroutineScope) -> DeviceLinkingStore? = { scope ->
            deviceLink?.let { link ->
                DeviceLinkingStore(
                    link = link,
                    reconcileFailure = deps.reconcileFailure,
                    onRecoveryFailure = deps.onRecoveryFailure,
                    capture = scanner,
                    secureStore = deps.secureStore,
                    keyConfirmation = deps.keyConfirmation,
                    executor = deps.executor,
                    mapping = deps.mapping,
                    scope = scope,
                    accountEmail = deps.accountEmail,
                    crypto = deps.crypto,
                    clock = deps.clock,
                    ioDispatcher = deps.ioDispatcher
                )
            }
        }
    }
}
