package com.memrynote.app.features.vaults

import com.memrynote.app.app.LaunchSnapshot
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.features.sync.VaultFilling
import com.memrynote.core.AuthException
import com.memrynote.core.AuthState
import com.memrynote.core.BillingStatus
import com.memrynote.core.VaultSummary
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

@Suppress("LongParameterList", "TooManyFunctions")
class VaultSelectionStore(
    private val registry: VaultRegistry,
    private val opener: VaultOpening,
    private val openVaultHost: OpenVaultHost,
    private val snapshot: LaunchSnapshot,
    private val telemetry: Telemetry,
    private val mapping: ErrorMapping,
    val local: LocalVaultStore,
    private val account: VaultAccountSupport = VaultAccountSupport(),
    parentScope: CoroutineScope,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val syncLog: Log = Log.sync,
    private val storageLog: Log = Log.storage
) : AutoCloseable {
    private val storeScope =
        CoroutineScope(SupervisorJob(parentScope.coroutineContext[Job]) + Dispatchers.Main.immediate)
    private val registryMutex = Mutex()

    private val _phase = MutableStateFlow<VaultSelectionPhase>(VaultSelectionPhase.Loading)
    val phase: StateFlow<VaultSelectionPhase> = _phase.asStateFlow()

    private val _isSwitchable = MutableStateFlow(false)
    val isSwitchable: StateFlow<Boolean> = _isSwitchable.asStateFlow()

    private val _registryNotice = MutableStateFlow<UserFacingError?>(null)
    val registryNotice: StateFlow<UserFacingError?> = _registryNotice.asStateFlow()

    private val _isRecheckingRegistry = MutableStateFlow(false)
    val isRecheckingRegistry: StateFlow<Boolean> = _isRecheckingRegistry.asStateFlow()

    private val _removedVault = MutableStateFlow<VaultSummary?>(null)
    val removedVault: StateFlow<VaultSummary?> = _removedVault.asStateFlow()

    private val _localPrompt = MutableStateFlow<LocalVaultPrompt?>(null)
    val localPrompt: StateFlow<LocalVaultPrompt?> = _localPrompt.asStateFlow()

    private val _isMergingLocalVault = MutableStateFlow(false)
    val isMergingLocalVault: StateFlow<Boolean> = _isMergingLocalVault.asStateFlow()

    private val _canAskAboutLocalVault = MutableStateFlow(computeCanAskAboutLocalVault())
    val canAskAboutLocalVault: StateFlow<Boolean> = _canAskAboutLocalVault.asStateFlow()

    private var loadGeneration: Int = 0
    private var isLoading: Boolean = false
    private var hasLoadedOnce: Boolean = false
    private var hasOpenFiller: Boolean = false

    fun syncable(vaultId: String): Boolean = account.syncablePredicate(vaultId)

    fun ensureLoaded() {
        if (hasLoadedOnce || isLoading || _phase.value !is VaultSelectionPhase.Loading) return
        hasLoadedOnce = true
        storeScope.launch { load() }
    }

    fun selectVault(summary: VaultSummary) {
        storeScope.launch { open(summary, source = VaultOpenSource.SELECT) }
    }
    fun requestChooseAgain() {
        storeScope.launch { chooseAgain() }
    }
    fun requestRegistryRecheck() {
        storeScope.launch { registryReachable() }
    }
    fun requestAskAboutLocalVault() {
        storeScope.launch { askAboutLocalVault() }
    }
    fun requestMergeLocalVault(prompt: LocalVaultPrompt) {
        storeScope.launch { mergeLocalVault(prompt) }
    }
    suspend fun accountVaults(): List<VaultSummary> = readRegistrySerialized()

    suspend fun fetchBillingForPrompt(): BillingStatus? = runFetchBillingForPrompt()

    suspend fun load(preferredId: String? = null) {
        if (isLoading) return
        isLoading = true
        try {
            loadGeneration += 1
            dismissRemovedVaultNotice()
            if (_phase.value !is VaultSelectionPhase.Loading) dropVault()
            _phase.value = VaultSelectionPhase.Loading
            if (currentAuthState() is AuthState.SessionExpired) {
                if (!reopenAfterExpiry()) {
                    _phase.value = VaultSelectionPhase.Unreadable(mapping.userFacing(AuthException.SessionExpired()))
                }
            } else {
                loadFromRegistry(preferredId)
            }
        } finally {
            isLoading = false
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun loadFromRegistry(preferredId: String?) {
        val summaries =
            try {
                readRegistrySerialized()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (t: Throwable) {
                handleLoadFailure(t)
                return
            }
        _registryNotice.value = null
        _isSwitchable.value = summaries.size > 1
        _canAskAboutLocalVault.value = computeCanAskAboutLocalVault()
        syncLog.info("read the vault registry", LogDetail.Count(summaries.size))
        val last = snapshot.lastVault
        snapshot.prune(keeping = summaries.mapTo(HashSet(summaries.size)) { it.id })
        if (last != null && snapshot.lastVault == null) openVaultHost.closeVaultGraph()
        if (summaries.isEmpty()) {
            _phase.value = VaultSelectionPhase.Empty
        } else {
            val pick = VaultAutoOpen.pick(summaries, snapshot.lastVault, local, preferredId)
            if (pick == null) {
                _phase.value = VaultSelectionPhase.Choosing(summaries)
            } else {
                open(pick, source = VaultOpenSource.AUTO)
            }
        }
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun open(summary: VaultSummary, source: VaultOpenSource = VaultOpenSource.SELECT) {
        val generation = ++loadGeneration
        _phase.value = VaultSelectionPhase.Opening(summary)
        try {
            val authState = currentAuthState()
            val canSync = authState is AuthState.Registered && syncable(summary.id)
            val verifier = vaultVerifier(summary.id, authState, canSync)
            val owner = vaultOwner
            val mint = if (canSync) account.fillerMint else null
            owner.select(summary.id) {
                if (!isOpening(generation)) return@select
                var retryOffline = false
                suspend fun accept(opened: OpenedVault, filler: VaultFilling?): Boolean {
                    val epoch = owner.generation
                    val state = currentAuthState()
                    retryOffline = filler != null && state is AuthState.SessionExpired
                    if (!canPublish(generation, epoch, state, retryOffline)) return false
                    snapshot.vaultOpened(summary, verifier = verifier)
                    openVaultHost.openVaultGraph(summary, opened.vault, opened.directory, filler)
                    hasOpenFiller = filler != null
                    _phase.value = VaultSelectionPhase.Opened(summary)
                    _localPrompt.value =
                        if (state is AuthState.SessionExpired) null else LocalVaultPrompt.of(summary, local)
                    _canAskAboutLocalVault.value = computeCanAskAboutLocalVault()
                    storageLog.notice("a vault was opened")
                    telemetry.trackVaultOpened(source)
                    account.syncTelemetry?.vaultOpened(syncs = hasOpenFiller)
                    return true
                }
                owner.acquire(opener, summary, mint, ::accept)
                if (retryOffline && isOpening(generation)) owner.acquire(opener, summary, null, ::accept)
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (t: Throwable) {
            if (generation != loadGeneration) return
            val mapped = mapping.userFacing(t)
            storageLog.error("a vault could not be opened", LogDetail.Code(mapped.code))
            dropVault()
            _phase.value = VaultSelectionPhase.FailedToOpen(summary, mapped)
        }
    }

    private fun isOpening(generation: Int) = generation == loadGeneration && storeScope.isActive

    private fun canPublish(generation: Int, epoch: Long, state: AuthState?, retryOffline: Boolean): Boolean {
        val eligible = state == null || state is AuthState.Registered || state is AuthState.SessionExpired
        val current = epoch == vaultOwner.generation && isOpening(generation)
        return eligible && !retryOffline && current
    }

    internal val errorMapping: ErrorMapping
        get() = mapping

    internal val syncLogger: Log
        get() = syncLog

    internal val storageLogger: Log
        get() = storageLog

    internal val localVaultMerge: LocalVaultMerge?
        get() = account.localMerge

    internal val accountSupport: VaultAccountSupport
        get() = account

    internal val vaultOwner: VaultOwner
        get() = openVaultHost.vaultOwner

    internal fun setMergingLocalVault(value: Boolean) {
        _isMergingLocalVault.value = value
    }

    internal fun updateLocalPrompt(prompt: LocalVaultPrompt?) {
        _localPrompt.value = prompt
    }

    internal fun refreshCanAskAboutLocalVault() {
        _canAskAboutLocalVault.value = computeCanAskAboutLocalVault()
    }

    internal fun currentLoadGeneration(): Int = loadGeneration

    internal fun setRecheckingRegistry(value: Boolean) {
        _isRecheckingRegistry.value = value
    }

    internal fun updateRegistryNotice(error: UserFacingError?) {
        _registryNotice.value = error
    }

    internal suspend fun readRegistrySerialized(): List<VaultSummary> = registryMutex.withLock { registry.vaults() }

    internal suspend fun readCurrentAuthState(): AuthState? = currentAuthState()

    internal suspend fun applyRecheckSuccess(opened: VaultSummary, summaries: List<VaultSummary>) {
        snapshot.prune(keeping = summaries.mapTo(HashSet(summaries.size)) { it.id })
        val row = summaries.firstOrNull { it.id == opened.id }
        if (row == null) {
            load()
            _removedVault.value = opened
            return
        }
        _registryNotice.value = null
        _isSwitchable.value = summaries.size > 1
        _canAskAboutLocalVault.value = computeCanAskAboutLocalVault()
        if (row != opened) {
            snapshot.vaultOpened(row)
            _phase.value = VaultSelectionPhase.Opened(row)
        }
        if (!hasOpenFiller && account.fillerMint != null && syncable(row.id)) {
            open(row, source = VaultOpenSource.AUTO)
        }
    }

    suspend fun registryReachable() = runRegistryRecheck()

    suspend fun chooseAgain() {
        if (currentAuthState() !is AuthState.SessionExpired) {
            when (_phase.value) {
                is VaultSelectionPhase.Opened,
                is VaultSelectionPhase.FailedToOpen -> snapshot.vaultClosed()

                VaultSelectionPhase.Loading,
                is VaultSelectionPhase.Choosing,
                VaultSelectionPhase.Empty,
                is VaultSelectionPhase.Unreadable,
                VaultSelectionPhase.Offline,
                is VaultSelectionPhase.Opening -> Unit
            }
        }
        dropVault()
        _registryNotice.value = null
        load()
    }

    fun pauseSync() {
        hasOpenFiller = false
        _localPrompt.value = null
        openVaultHost.pauseVaultSync()
    }
    fun dismissRemovedVaultNotice() {
        _removedVault.value = null
    }

    fun keepLocalVault() {
        local.setKeptLocal(true)
        _localPrompt.value = null
        _canAskAboutLocalVault.value = computeCanAskAboutLocalVault()
    }

    fun dismissLocalPrompt() {
        if (!_isMergingLocalVault.value) _localPrompt.value = null
    }

    suspend fun askAboutLocalVault() {
        local.setKeptLocal(false)
        _canAskAboutLocalVault.value = computeCanAskAboutLocalVault()
        chooseAgain()
    }

    suspend fun mergeLocalVault(prompt: LocalVaultPrompt) = runLocalVaultMerge(prompt)

    fun dropVault() {
        loadGeneration += 1
        hasOpenFiller = false
        _localPrompt.value = null
        openVaultHost.closeVaultGraph()
    }

    override fun close() {
        storeScope.cancel()
        dropVault()
    }

    private suspend fun handleLoadFailure(error: Throwable) {
        val mapped = mapping.userFacing(error)
        syncLog.error("the vault registry could not be read", LogDetail.Code(mapped.code))
        if (currentAuthState() is AuthState.SessionExpired && reopenAfterExpiry()) return
        val cached = cachedVault()
        if (mapped.code in VaultRegistryFaults.LOCAL_FIRST_CODES && cached != null) {
            open(registry.named(cached), source = VaultOpenSource.AUTO)
            if (_phase.value is VaultSelectionPhase.Opened) _registryNotice.value = mapped
            return
        }
        _phase.value =
            if (mapped.code == VaultRegistryFaults.OFFLINE_CODE) {
                VaultSelectionPhase.Offline
            } else {
                VaultSelectionPhase.Unreadable(mapped)
            }
    }

    private suspend fun cachedVault(): VaultSummary? {
        val last = snapshot.lastVaultSummary
        return when {
            last == null -> null

            account.session == null || local.isUnattached(last.id) -> last

            else ->
                account.lookupAccountVault?.invoke()
                    ?: withContext(ioDispatcher) { snapshot.accountVault(account.secureStore) }
        }
    }

    private suspend fun vaultVerifier(id: String, state: AuthState?, canSync: Boolean): String? {
        if (state !is AuthState.Registered || (!canSync && !local.isOfflineCopy(id))) return null
        return account.deriveVerifier?.invoke(id) ?: withContext(ioDispatcher) {
            LaunchSnapshot.deriveVerifier(id, account.secureStore)
        }
    }

    private suspend fun reopenAfterExpiry(): Boolean {
        val last = cachedVault()
        val hasLocalCopy = last != null && withContext(ioDispatcher) { opener.hasLocalData(last.id) }
        return if (last != null && hasLocalCopy) {
            open(registry.named(last), source = VaultOpenSource.AUTO)
            true
        } else {
            val localSummary = local.summary
            if (localSummary != null && !local.isAttached) {
                open(localSummary, source = VaultOpenSource.AUTO)
                true
            } else {
                false
            }
        }
    }

    private suspend fun currentAuthState(): AuthState? {
        val currentSession = account.session
        val currentExecutor = account.executor
        return when {
            currentSession == null -> null
            currentExecutor == null -> currentSession.state()
            else -> currentExecutor.run { currentSession.state() }
        }
    }

    private fun computeCanAskAboutLocalVault(): Boolean {
        val id = local.id ?: return false
        return local.isUnattached(id) && local.isRefusedByLimit && local.isKeptLocal
    }
}
