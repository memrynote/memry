package com.memrynote.app.features.unlock

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.features.vaults.VaultRegistryFaults
import com.memrynote.core.BillingStatus
import com.memrynote.core.EncryptionKeyState
import com.memrynote.core.KeyMaterial
import com.memrynote.core.SecureStore
import com.memrynote.core.SecureStoreKey
import java.time.Duration
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Owns the signed-in account's encryption gate for the current app session:
 * resolves billing + key confirmation state, verifies unconfirmed local keys
 * live against `/auth/key-verifier`, throttles foreground re-checks, tracks
 * session-scoped "Not now" dismissal, and handles entitlement updates.
 */
@Suppress("LongParameterList", "TooManyFunctions")
class EncryptionGateCoordinator(
    private val fetchBilling: suspend () -> BillingStatus,
    private val fetchKeyMaterial: suspend () -> KeyMaterial?,
    private val secureStore: SecureStore,
    private val keyConfirmation: AccountKeyConfirmationStore,
    private val executor: CoreExecutor,
    private val mapping: ErrorMapping,
    private val scope: CoroutineScope,
    private val crypto: RecoveryCrypto = CoreRecoveryCrypto,
    private val clock: () -> Instant = { Instant.now() },
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val authLog: Log = Log.auth,
    private val secureStoreLog: Log = Log.secureStore,
    private val reconcileSessionFailure: suspend (Throwable) -> Boolean = { false },
    private val retryRecovery: suspend () -> Unit = {}
) {
    private val _phase = MutableStateFlow<GatePhase>(GatePhase.Checking)
    val phase: StateFlow<GatePhase> = _phase.asStateFlow()

    private val _setupDismissedForSession = MutableStateFlow(false)
    val setupDismissedForSession: StateFlow<Boolean> = _setupDismissedForSession.asStateFlow()

    private val _userRequestedGate = MutableStateFlow(false)
    val userRequestedGate: StateFlow<Boolean> = _userRequestedGate.asStateFlow()

    private val _lastBilling = MutableStateFlow<BillingStatus?>(null)
    val lastBilling: StateFlow<BillingStatus?> = _lastBilling.asStateFlow()

    private val _entitlementRevision = MutableStateFlow(0)
    val entitlementRevision: StateFlow<Int> = _entitlementRevision.asStateFlow()

    private val _presentation = MutableStateFlow<GatePresentation>(GatePresentation.Checking)
    val presentation: StateFlow<GatePresentation> = _presentation.asStateFlow()

    private var lastRefreshAt: Instant? = null
    private var isRefreshing: Boolean = false
    private var resolutionGeneration: Int = 0
    private var verificationJob: Job? = null

    val state: EncryptionGateState?
        get() = (_phase.value as? GatePhase.Resolved)?.state

    val allowsSync: Boolean
        get() = state?.allowsSync == true

    @Suppress("TooGenericExceptionCaught")
    suspend fun checkInitial() {
        if (_phase.value !is GatePhase.Checking || isRefreshing) return
        isRefreshing = true
        lastRefreshAt = clock()
        try {
            if (!checkRecovery()) applyBilling(fetchBilling())
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (t: Throwable) {
            if (reconcileSessionFailure(t) || checkRecovery()) return
            val mapped = mapping.userFacing(t)
            authLog.error("could not check billing for encryption gate", LogDetail.Code(mapped.code))
            resolutionGeneration += 1
            commit(resolveOffline(), null)
        } finally {
            isRefreshing = false
        }
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun refreshIfNeeded(force: Boolean = false) {
        if (_phase.value is GatePhase.Checking) {
            checkInitial()
            return
        }
        if (!canRefresh(force)) return
        isRefreshing = true
        lastRefreshAt = clock()
        try {
            if (force && state is EncryptionGateState.RecoveryRequired) retryRecovery()
            if (!checkRecovery()) applyBilling(fetchBilling())
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (t: Throwable) {
            if (!reconcileSessionFailure(t)) {
                val mapped = mapping.userFacing(t)
                authLog.info("foreground encryption gate refresh did not reach server", LogDetail.Code(mapped.code))
            }
        } finally {
            isRefreshing = false
        }
    }

    private suspend fun resolveOffline(): EncryptionGateState {
        if (keyConfirmation.awaitingVerification) return EncryptionGateState.VerificationRequired
        val key = readMasterKey()
        return try {
            // Registration clears the previous session's confirmation. Older records may lack its owner.
            val incomplete =
                keyConfirmation.confirmedAccountEmail.isNullOrBlank() || keyConfirmation.confirmedVerifier == null
            when {
                key == null -> EncryptionGateState.NotRequired

                keyConfirmation.isConfirmed && incomplete -> EncryptionGateState.VerificationRequired

                else -> {
                    val confirmed = executor.run { keyConfirmation.isConfirmed(key) }
                    EncryptionGateState.resolve(null, hasMasterKey = true, isMasterKeyConfirmed = confirmed)
                }
            }
        } finally {
            key?.fill(0)
        }
    }

    private fun canRefresh(force: Boolean): Boolean {
        val alreadyConfirmedOnline = state is EncryptionGateState.Ready && _lastBilling.value != null
        val last = lastRefreshAt
        val throttled = !force && last != null && Duration.between(last, clock()) < FOREGROUND_REFRESH_INTERVAL
        return !alreadyConfirmedOnline && !throttled && !isRefreshing
    }

    internal suspend fun checkRecovery(): Boolean {
        if (!withContext(ioDispatcher) { secureStore.hasPendingRecovery() }) return false
        cancelVerification()
        setPhase(GatePhase.Resolved(EncryptionGateState.RecoveryRequired))
        return true
    }

    suspend fun applyBilling(billing: BillingStatus) {
        cancelVerification()
        resolveBilling(billing)
    }

    fun receiveBillingUpdate(billing: BillingStatus) {
        cancelVerification()
        verificationJob = scope.launch {
            if (resolveBilling(billing)) _entitlementRevision.value += 1
        }
    }

    private suspend fun resolveBilling(billing: BillingStatus): Boolean {
        val generation = resolutionGeneration
        if (checkRecovery()) return false
        val resolved = resolveImmediate(billing) ?: resolveWithServerCheck(billing)
        val current = generation == resolutionGeneration
        if (current) commit(resolved, billing)
        return current
    }

    suspend fun waitForVerification() {
        verificationJob?.join()
    }

    fun dismissSetupForSession() {
        _setupDismissedForSession.value = true
        _userRequestedGate.value = false
        recomputePresentation()
    }

    fun requestGate() {
        if (state?.isPending != true) return
        _userRequestedGate.value = true
        recomputePresentation()
    }

    fun prepareForWebCheckout() {
        lastRefreshAt = null
    }

    fun markSetupCompleted() {
        _lastBilling.value = _lastBilling.value?.copy(encryptionKeyState = EncryptionKeyState.CONFIGURED)
        markUnlocked()
    }

    fun markUnlocked() {
        cancelVerification()
        _setupDismissedForSession.value = false
        _userRequestedGate.value = false
        setPhase(GatePhase.Resolved(EncryptionGateState.Ready))
    }

    fun markAlreadyConfigured() {
        cancelVerification()
        val current = _lastBilling.value
        if (current != null) {
            _lastBilling.value = current.copy(encryptionKeyState = EncryptionKeyState.CONFIGURED)
        }
        _setupDismissedForSession.value = false
        _userRequestedGate.value = true
        setPhase(GatePhase.Resolved(EncryptionGateState.UnlockNeeded))
    }

    fun close() {
        cancelVerification()
    }

    private fun cancelVerification() {
        verificationJob?.cancel()
        verificationJob = null
        resolutionGeneration += 1
    }

    private suspend fun resolveImmediate(billing: BillingStatus): EncryptionGateState? {
        if (billing.encryptionKeyState == EncryptionKeyState.UNCONFIGURED) {
            keyConfirmation.clear()
        }
        return when {
            !EncryptionGateState.isPaidActive(billing, clock()) -> EncryptionGateState.NotRequired

            billing.encryptionKeyState == EncryptionKeyState.UNCONFIGURED ->
                EncryptionGateState.SetupNeeded(EncryptionGateState.displayPlanName(billing.plan))

            else -> resolvePaidImmediate(billing)
        }
    }

    private suspend fun resolvePaidImmediate(billing: BillingStatus): EncryptionGateState? {
        val masterKey = readMasterKey()
        return if (masterKey != null) {
            try {
                // A different device may have reset the account since the last session.
                val confirmed =
                    state is EncryptionGateState.Ready && _lastBilling.value != null &&
                        executor.run { keyConfirmation.isConfirmed(masterKey, billing.email) }
                if (confirmed) EncryptionGateState.Ready else null
            } finally {
                masterKey.fill(0)
            }
        } else if (billing.encryptionKeyState == EncryptionKeyState.CONFIGURED) {
            EncryptionGateState.UnlockNeeded
        } else {
            null
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun resolveWithServerCheck(billing: BillingStatus): EncryptionGateState {
        val masterKey = readMasterKey()
        if (masterKey != null) {
            return try {
                verifyMasterKeyLive(masterKey, billing)
            } finally {
                masterKey.fill(0)
            }
        }
        return try {
            val material = fetchKeyMaterial()
            if (material == null || material.encryptionKeyState == EncryptionKeyState.UNCONFIGURED) {
                keyConfirmation.clear()
                EncryptionGateState.SetupNeeded(EncryptionGateState.displayPlanName(billing.plan))
            } else {
                EncryptionGateState.UnlockNeeded
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (t: Throwable) {
            val mapped = mapping.userFacing(t)
            authLog.error("could not check key material for legacy billing response", LogDetail.Code(mapped.code))
            EncryptionGateState.NotRequired
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun verifyMasterKeyLive(masterKey: ByteArray, billing: BillingStatus): EncryptionGateState = try {
        val material = fetchKeyMaterial()
        if (material == null || material.encryptionKeyState == EncryptionKeyState.UNCONFIGURED) {
            keyConfirmation.clear()
            EncryptionGateState.SetupNeeded(EncryptionGateState.displayPlanName(billing.plan))
        } else {
            val matches =
                executor.run {
                    val localVerifier =
                        try {
                            crypto.verifier(masterKey)
                        } catch (_: Throwable) {
                            null
                        }
                    localVerifier != null && crypto.matches(localVerifier, material.keyVerifier)
                }
            if (matches) {
                keyConfirmation.markConfirmed(keyVerifier = material.keyVerifier, accountEmail = billing.email)
                EncryptionGateState.Ready
            } else {
                authLog.notice("local master key did not match server verifier; removing stale key")
                deleteMasterKey()
                keyConfirmation.clear()
                EncryptionGateState.UnlockNeeded
            }
        }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (t: Throwable) {
        val mapped = mapping.userFacing(t)
        authLog.error("could not verify local master key against server", LogDetail.Code(mapped.code))
        if (mapped.code in VaultRegistryFaults.LOCAL_FIRST_CODES) {
            executor.run { keyConfirmation.verificationFallback(masterKey, billing.email) }
        } else {
            EncryptionGateState.NotRequired
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun readMasterKey(): ByteArray? = withContext(ioDispatcher) {
        try {
            secureStore.get(SecureStoreKey.MASTER_KEY)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (t: Throwable) {
            val mapped = mapping.userFacing(t)
            secureStoreLog.error("could not read the master key for encryption gate", LogDetail.Code(mapped.code))
            null
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun deleteMasterKey() {
        withContext(ioDispatcher) {
            try {
                secureStore.delete(SecureStoreKey.MASTER_KEY)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (t: Throwable) {
                val mapped = mapping.userFacing(t)
                secureStoreLog.error("could not delete mismatched master key", LogDetail.Code(mapped.code))
            }
        }
    }

    private fun commit(resolved: EncryptionGateState, billing: BillingStatus?) {
        val previous = state
        _lastBilling.value = billing
        lastRefreshAt = clock()
        if (previous is EncryptionGateState.NotRequired && resolved.isPending) {
            _setupDismissedForSession.value = false
        }
        if (resolved is EncryptionGateState.OfflineConfirmed) keyConfirmation.requiresLiveCheck = true
        if (resolved is EncryptionGateState.VerificationRequired) keyConfirmation.requireVerification()
        if (!resolved.isPending) {
            _setupDismissedForSession.value = false
            _userRequestedGate.value = false
        }
        setPhase(GatePhase.Resolved(resolved))
    }

    private fun setPhase(next: GatePhase) {
        _phase.value = next
        recomputePresentation()
    }

    private fun recomputePresentation() {
        _presentation.value =
            GatePresentation.of(
                phase = _phase.value,
                dismissedForSession = _setupDismissedForSession.value,
                userRequestedGate = _userRequestedGate.value
            )
    }

    companion object {
        val FOREGROUND_REFRESH_INTERVAL: Duration = Duration.ofSeconds(30)
    }
}
