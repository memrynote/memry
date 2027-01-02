package com.memrynote.app.features.vaults

import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.seams.VaultFiles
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
    fun pick(rows: List<VaultSummary>, last: String?, local: LocalVaultStore): VaultSummary? {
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

class LocalVaultMergeBlocked(val targetName: String) : Exception("Target vault has pending changes")

class LocalVaultMerge(
    private val files: VaultFiles,
    private val hasPending: suspend (String) -> Boolean,
    private val confirm: suspend (String, String) -> Unit,
    private val labelText: (VaultSummary) -> String = { VaultLabel.of(it).fallbackText },
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val log: Log = Log.storage
) {
    suspend fun run(localId: String, into: VaultSummary) {
        val source = files.vaultDirectory(localId)
        val destination = files.vaultDirectory(into.id)
        if (!source.exists()) {
            throw StorageException.NotFound("the local vault folder was not found")
        }
        // Validate source ownership before replacing the account's copy.
        hasPending(localId)
        if (destination.exists()) {
            if (hasPending(into.id)) {
                throw LocalVaultMergeBlocked(labelText(into))
            }
        }
        confirm(localId, into.id)
        withContext(ioDispatcher) {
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
    if (isMergingLocalVault.value || localPrompt.value != prompt || local.id != prompt.id) return
    setMergingLocalVault(true)
    try {
        dropVault()
        merge.run(localId = prompt.local.id, into = prompt.target)
        local.forget()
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
    updateLocalPrompt((localPrompt.value ?: prompt).copy(failure = mapped))
}
