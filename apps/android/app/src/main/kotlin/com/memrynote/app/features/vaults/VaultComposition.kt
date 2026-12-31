package com.memrynote.app.features.vaults

import com.memrynote.app.R
import com.memrynote.app.app.AppGraph
import com.memrynote.app.app.LaunchSnapshot
import com.memrynote.core.AuthSession
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.AuthState
import com.memrynote.core.SecureStoreKey
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

interface VaultStoreFactory {
    suspend fun accountSelection(state: AuthState): VaultSelectionStore?

    fun signedInLocalSelection(state: AuthState): VaultSelectionStore?

    fun localSelection(): VaultSelectionStore
}

class AppVaultStoreFactory(private val app: AppGraph, private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO) :
    VaultStoreFactory {
    private val opener: VaultOpening by lazy {
        IdentityEnsuringOpener(
            inner = CoreVaultOpener(files = app.vaultFiles, executor = app.executor),
            secureStore = app.secureStore,
            executor = app.executor
        )
    }

    override suspend fun accountSelection(state: AuthState): VaultSelectionStore? {
        val session = app.authStartup.session
        val eligible = session != null && isAccountStateEligible(state, session)
        return if (!eligible) {
            null
        } else {
            buildAccountSelection(session)
        }
    }

    override fun signedInLocalSelection(state: AuthState): VaultSelectionStore? {
        val session = app.authStartup.session
        return if (state is AuthState.Registered && session != null) {
            VaultSelectionStore(
                registry = EnsuringLocalVaultRegistry(store = app.localVaultStore),
                opener = opener,
                openVaultHost = app,
                snapshot = app.launchSnapshot,
                telemetry = app.telemetry,
                mapping = app.errorMapping,
                local = app.localVaultStore,
                account =
                    VaultAccountSupport(
                        session = session,
                        executor = app.executor,
                        secureStore = app.secureStore,
                        syncablePredicate = { false },
                        syncTelemetry = app.syncTelemetry
                    ),
                parentScope = app.scope,
                ioDispatcher = ioDispatcher
            )
        } else {
            null
        }
    }

    override fun localSelection(): VaultSelectionStore = VaultSelectionStore(
        registry = LocalVaultRegistry(store = app.localVaultStore),
        opener = opener,
        openVaultHost = app,
        snapshot = app.launchSnapshot,
        telemetry = app.telemetry,
        mapping = app.errorMapping,
        local = app.localVaultStore,
        account =
            VaultAccountSupport(
                secureStore = app.secureStore,
                syncablePredicate = { false },
                syncTelemetry = app.syncTelemetry
            ),
        parentScope = app.scope,
        ioDispatcher = ioDispatcher
    )

    private suspend fun isAccountStateEligible(state: AuthState, session: AuthSessionInterface): Boolean =
        when (state) {
            is AuthState.Registered -> true

            is AuthState.SessionExpired -> canOpenExpiredAccountVault(session)

            is AuthState.SignedOut,
            is AuthState.AwaitingOtp,
            is AuthState.AwaitingProviderToken,
            is AuthState.SetupPending,
            is AuthState.SetupExpired,
            is AuthState.Refreshing,
            is AuthState.Revoked -> false
        }

    private fun buildAccountSelection(session: AuthSessionInterface): VaultSelectionStore {
        val local = app.localVaultStore
        val coreSession: AuthSession? = app.authStartup.coreSession
        val content = coreSession?.let { LocalVaultContent(app.vaultFiles, it, app.executor) }
        val copies = ResetVaultCopies(app.prefs, opener, app.appContext.getString(R.string.cloud_reset_offline))
        val registry = buildAccountRegistry(session, local, content, copies)
        val merge = content?.let { buildLocalMerge(it) }
        return VaultSelectionStore(
            registry = registry,
            opener = opener,
            openVaultHost = app,
            snapshot = app.launchSnapshot,
            telemetry = app.telemetry,
            mapping = app.errorMapping,
            local = local,
            account =
                VaultAccountSupport(
                    session = session,
                    executor = app.executor,
                    secureStore = app.secureStore,
                    syncablePredicate = { vaultId -> !local.isUnattached(vaultId) && !local.isOfflineCopy(vaultId) },
                    localMerge = merge,
                    fillerMint = app.fillerMint(),
                    syncTelemetry = app.syncTelemetry
                ),
            parentScope = app.scope,
            ioDispatcher = ioDispatcher
        )
    }

    private fun buildAccountRegistry(
        session: AuthSessionInterface,
        local: LocalVaultStore,
        content: LocalVaultContent?,
        copies: ResetVaultCopies
    ): VaultRegistry {
        val coreRegistry =
            CoreVaultRegistry(
                session = session,
                executor = app.executor,
                copies = copies,
                readMasterKey = ::readMasterKey
            )
        val attach =
            LocalVaultAttach(
                session = session,
                executor = app.executor,
                store = local,
                snapshot = app.launchSnapshot,
                mapping = app.errorMapping,
                deriveVerifier = { vaultId ->
                    withContext(ioDispatcher) { LaunchSnapshot.deriveVerifier(vaultId, app.secureStore) }
                },
                isEmpty = { vaultId -> content?.isEmpty(vaultId) ?: false }
            )
        return AttachingVaultRegistry(inner = coreRegistry, attach = attach, copies = copies)
    }

    private fun buildLocalMerge(content: LocalVaultContent): LocalVaultMerge = LocalVaultMerge(
        files = app.vaultFiles,
        hasPending = { vaultId -> !content.isEmpty(vaultId) },
        labelText = { summary ->
            when (val label = VaultLabel.of(summary)) {
                is VaultLabel.Named -> label.name
                VaultLabel.Unnamed -> app.appContext.getString(R.string.vaults_unnamed)
                VaultLabel.BlankName -> app.appContext.getString(R.string.vaults_blank_name)
            }
        },
        ioDispatcher = ioDispatcher
    )

    @Suppress("TooGenericExceptionCaught")
    private suspend fun canOpenExpiredAccountVault(session: AuthSessionInterface): Boolean {
        val currentState = app.executor.run { session.state() }
        val masterKey = if (currentState is AuthState.SessionExpired) readMasterKey() else null
        return if (masterKey == null) {
            false
        } else {
            try {
                app.executor.run { app.keyConfirmation.isConfirmed(masterKey) }
            } finally {
                masterKey.fill(0)
            }
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun readMasterKey(): ByteArray? = withContext(ioDispatcher) {
        try {
            app.secureStore.get(SecureStoreKey.MASTER_KEY)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Throwable) {
            null
        }
    }
}
