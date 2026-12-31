package com.memrynote.app.features.vaults

import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.seams.VaultFiles
import com.memrynote.core.CloudResetStatus
import com.memrynote.core.StorageException
import com.memrynote.core.VaultSummary
import java.io.File
import java.io.IOException
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

object VaultAutoOpen {
    fun pick(
        rows: List<VaultSummary>,
        last: String?,
        local: LocalVaultStore,
        preferredId: String? = null
    ): VaultSummary? {
        if (preferredId != null) return rows.find { it.id == preferredId }
        val waiting = LocalVaultPrompt.waitingId(local)
        val remembered =
            if (last != null && last != waiting) {
                rows.firstOrNull { it.id == last }
            } else {
                null
            }
        val singleAccount =
            if (waiting != null) {
                rows.singleOrNull { it.id != waiting }
            } else {
                null
            }
        return when {
            rows.size <= 1 -> rows.firstOrNull()
            remembered != null -> remembered
            else -> singleAccount
        }
    }
}

data class LocalVaultPrompt(val local: VaultSummary, val target: VaultSummary, val failure: UserFacingError? = null) {
    val id: String
        get() = local.id

    companion object {
        fun of(opened: VaultSummary, local: LocalVaultStore): LocalVaultPrompt? {
            if (local.isOfflineCopy(opened.id)) return null
            val summary = local.summary
            val eligible = summary != null && summary.id == waitingId(local) && opened.id != summary.id
            return if (eligible) {
                LocalVaultPrompt(local = summary, target = opened, failure = null)
            } else {
                null
            }
        }

        fun waitingId(local: LocalVaultStore): String? {
            val id = local.id ?: return null
            return if (local.isUnattached(id) && local.isRefusedByLimit && !local.isKeptLocal) {
                id
            } else {
                null
            }
        }
    }
}

class LocalVaultMergeBlocked(val targetName: String) : Exception("Cannot replace an offline or unsynced vault")

class LocalVaultMerge(
    private val files: VaultFiles,
    private val hasPending: suspend (String) -> Boolean,
    private val labelText: (VaultSummary) -> String = { VaultLabel.of(it).fallbackText },
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val log: Log = Log.storage
) {
    suspend fun run(localId: String, into: VaultSummary, isOfflineCopy: (String) -> Boolean) {
        val source = files.vaultDirectory(localId)
        val destination = files.vaultDirectory(into.id)
        if (!source.exists()) {
            throw StorageException.NotFound("the local vault folder was not found")
        }
        val pending = destination.exists() && hasPending(into.id)
        withContext(ioDispatcher) {
            if (pending || isOfflineCopy(into.id)) throw LocalVaultMergeBlocked(labelText(into))
            if (destination.exists()) {
                val aside = File(files.vaultsDirectory(), ".replaced-${UUID.randomUUID()}")
                moveDirectory(destination, aside)
                if (!aside.deleteRecursively()) {
                    log.error("the replaced vault copy could not be removed")
                }
            }
            moveDirectory(source, destination)
        }
        log.notice("the local vault was merged into the account's vault")
    }

    private fun moveDirectory(source: File, destination: File) {
        try {
            try {
                Files.move(source.toPath(), destination.toPath(), StandardCopyOption.ATOMIC_MOVE)
            } catch (_: AtomicMoveNotSupportedException) {
                Files.move(source.toPath(), destination.toPath())
            }
        } catch (error: IOException) {
            throw StorageException.Failed("could not move the vault directory (${error::class.java.simpleName})")
        } catch (error: SecurityException) {
            throw StorageException.Failed("could not move the vault directory (${error::class.java.simpleName})")
        }
    }
}

@Suppress("TooGenericExceptionCaught")
internal suspend fun VaultSelectionStore.runLocalVaultMerge(prompt: LocalVaultPrompt) {
    val merge = localVaultMerge ?: return
    if (isMergingLocalVault.value) return
    setMergingLocalVault(true)
    try {
        // The picker includes local copies and can predate a reset on another device.
        val session = accountSupport.session
        val executor = accountSupport.executor
        val active = session != null && executor != null && executor.await {
            session.vaults().any { it.id == prompt.target.id } && session.cloudResetStatus() is CloudResetStatus.None
        }
        if (!active) throw LocalVaultMergeBlocked(VaultLabel.of(prompt.target).fallbackText)
        dropVault()
        vaultOwner.select(prompt.local.id) {
            merge.run(localId = prompt.local.id, into = prompt.target, isOfflineCopy = local::isOfflineCopy)
            local.forget()
        }
        refreshCanAskAboutLocalVault()
        setMergingLocalVault(false)
        load()
    } catch (cancelled: CancellationException) {
        setMergingLocalVault(false)
        throw cancelled
    } catch (blocked: LocalVaultMergeBlocked) {
        reopenPromptAfterMergeFailure(prompt, errorMapping.vaultMergeBlocked(blocked.targetName))
    } catch (t: Throwable) {
        reopenPromptAfterMergeFailure(prompt, errorMapping.userFacing(t))
    }
}

private suspend fun VaultSelectionStore.reopenPromptAfterMergeFailure(
    prompt: LocalVaultPrompt,
    mapped: UserFacingError
) {
    storageLogger.error("the local vault could not be merged", LogDetail.Code(mapped.code))
    setMergingLocalVault(false)
    load()
    if (!local.isOfflineCopy(prompt.target.id)) {
        updateLocalPrompt((localPrompt.value ?: prompt).copy(failure = mapped))
    }
}
