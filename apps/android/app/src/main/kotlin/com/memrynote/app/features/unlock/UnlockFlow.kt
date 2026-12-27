package com.memrynote.app.features.unlock

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.seams.QrScanner
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.DeviceLinkInterface
import com.memrynote.core.SecureStore
import java.time.Instant
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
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
    private val flowScope: CoroutineScope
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

    fun onForeground() {
        flowScope.launch {
            gate.refreshIfNeeded()
        }
    }

    override fun close() {
        unlockWatchJob?.cancel()
        unlockWatchJob = null
        linkStore?.close()
        linkStore = null
        phraseStore = null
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
                setupStore = null
                val activePhrase =
                    phraseStore ?: createPhraseStore().also { created ->
                        phraseStore = created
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
        setupStore = null
        clearUnlockStores()
    }

    private fun clearUnlockStores() {
        unlockWatchJob?.cancel()
        unlockWatchJob = null
        linkStore?.close()
        linkStore = null
        phraseStore = null
    }

    companion object {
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
            crypto: RecoveryCrypto = CoreRecoveryCrypto,
            clock: () -> Instant = { Instant.now() },
            ioDispatcher: CoroutineDispatcher = Dispatchers.IO
        ): UnlockFlow {
            val childScope =
                CoroutineScope(
                    SupervisorJob(parentScope.coroutineContext[Job]) + Dispatchers.Main.immediate
                )
            val gate =
                EncryptionGateCoordinator(
                    fetchBilling = { executor.await { session.billing() } },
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
            val accountEmail: () -> String? = { gate.lastBilling.value?.email }
            val setupFactory = createSetupFactory(
                session,
                secureStore,
                keyConfirmation,
                executor,
                mapping,
                accountEmail,
                crypto,
                ioDispatcher
            )
            val phraseFactory = createPhraseFactory(
                session,
                secureStore,
                keyConfirmation,
                executor,
                mapping,
                accountEmail,
                crypto,
                ioDispatcher
            )
            val linkFactory =
                createLinkFactory(
                    deviceLink = deviceLink,
                    scanner = scanner,
                    secureStore = secureStore,
                    keyConfirmation = keyConfirmation,
                    executor = executor,
                    mapping = mapping,
                    accountEmail = accountEmail,
                    crypto = crypto,
                    clock = clock,
                    ioDispatcher = ioDispatcher
                )
            return UnlockFlow(
                gate = gate,
                createSetupStore = setupFactory,
                createPhraseStore = phraseFactory,
                createLinkStore = linkFactory,
                flowScope = childScope
            )
        }

        @Suppress("LongParameterList")
        private fun createSetupFactory(
            session: AuthSessionInterface,
            secureStore: SecureStore,
            keyConfirmation: AccountKeyConfirmationStore,
            executor: CoreExecutor,
            mapping: ErrorMapping,
            accountEmail: () -> String?,
            crypto: RecoveryCrypto,
            ioDispatcher: CoroutineDispatcher
        ): (String?) -> AccountSetupStore {
            val accountSetting = CoreAccountSetting(session = session, executor = executor)
            return { planName ->
                AccountSetupStore(
                    account = accountSetting,
                    secureStore = secureStore,
                    keyConfirmation = keyConfirmation,
                    executor = executor,
                    mapping = mapping,
                    planName = planName,
                    accountEmail = accountEmail,
                    crypto = crypto,
                    ioDispatcher = ioDispatcher
                )
            }
        }

        @Suppress("LongParameterList")
        private fun createPhraseFactory(
            session: AuthSessionInterface,
            secureStore: SecureStore,
            keyConfirmation: AccountKeyConfirmationStore,
            executor: CoreExecutor,
            mapping: ErrorMapping,
            accountEmail: () -> String?,
            crypto: RecoveryCrypto,
            ioDispatcher: CoroutineDispatcher
        ): () -> RecoveryPhraseStore {
            val keyMaterialSource = CoreAccountKeyMaterial(session = session, executor = executor)
            return {
                RecoveryPhraseStore(
                    executor = executor,
                    source = keyMaterialSource,
                    secureStore = secureStore,
                    keyConfirmation = keyConfirmation,
                    mapping = mapping,
                    accountEmail = accountEmail,
                    crypto = crypto,
                    ioDispatcher = ioDispatcher
                )
            }
        }

        @Suppress("LongParameterList")
        private fun createLinkFactory(
            deviceLink: DeviceLinkInterface?,
            scanner: QrScanner,
            secureStore: SecureStore,
            keyConfirmation: AccountKeyConfirmationStore,
            executor: CoreExecutor,
            mapping: ErrorMapping,
            accountEmail: () -> String?,
            crypto: RecoveryCrypto,
            clock: () -> Instant,
            ioDispatcher: CoroutineDispatcher
        ): (CoroutineScope) -> DeviceLinkingStore? = { scope ->
            deviceLink?.let { link ->
                DeviceLinkingStore(
                    link = link,
                    capture = scanner,
                    secureStore = secureStore,
                    keyConfirmation = keyConfirmation,
                    executor = executor,
                    mapping = mapping,
                    scope = scope,
                    accountEmail = accountEmail,
                    crypto = crypto,
                    clock = clock,
                    ioDispatcher = ioDispatcher
                )
            }
        }
    }
}
