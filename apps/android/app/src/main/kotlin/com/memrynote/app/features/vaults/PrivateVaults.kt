package com.memrynote.app.features.vaults

import com.memrynote.app.app.AppGraph
import com.memrynote.app.features.auth.AuthPhase
import com.memrynote.app.features.auth.PrivateServer
import com.memrynote.app.seams.StoragePaths
import com.memrynote.app.seams.SystemFileAttributes
import com.memrynote.app.seams.VaultFiles
import com.memrynote.core.AuthState
import com.memrynote.core.OwnerKeyState
import com.memrynote.core.VaultEligibility
import com.memrynote.core.VaultSummary
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal class PrivateVaults(
    private val app: AppGraph,
    private val paths: StoragePaths = app.paths,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO
) {
    suspend fun retire() {
        app.closeVaultGraph()
        app.appLinks.take()
        app.launchSnapshot.clear()
        app.notificationCenter.cancel(app.notificationCenter.armed().map { it.identifier })
        app.notificationCenter.removeDelivered(app.notificationCenter.deliveredIdentifiers())
    }

    suspend fun reopen(server: PrivateServer, phase: AuthPhase.Private) {
        val id = server.rememberedVault(phase.server) ?: return
        val account = phase.account
        if (account?.state is AuthState.Registered) {
            val access = app.executor.await { account.owner.access() }
            if (access.key != OwnerKeyState.VERIFIED) {
                app.closeVaultGraph()
                return
            }
        }
        val summary = VaultSummary(id, null, null, null)
        open(server, phase, summary, restoring = true)
    }

    suspend fun open(server: PrivateServer, phase: AuthPhase.Private, summary: VaultSummary, restoring: Boolean) {
        val device = server.localDevice()
        val files = VaultFiles(
            app.shell.emitter,
            paths.privateServer(phase.server),
            SystemFileAttributes(app.appContext)
        )
        val opener = CoreVaultOpener(files, app.executor)
        val opened = withContext(ioDispatcher) {
            check(opener.hasLocalData(summary.id))
            opener.open(summary.id)
        }
        var installed = false
        try {
            val session = phase.account?.takeIf { it.state is AuthState.Registered }?.session
            app.executor.run {
                if (session != null) check(opened.vault.syncEligibility(session) == VaultEligibility.CURRENT)
                // A cached ID alone never permits reads. Rust verifies this device and folder even offline.
                device.notesWriter(opened.vault).close()
            }
            if (!restoring) server.rememberVault(phase.server, summary.id)
            app.openPrivateGraph(summary, opened.vault, opened.directory, device, session)
            installed = true
        } finally {
            if (!installed) app.executor.enqueue { opened.vault.close() }
        }
    }
}
