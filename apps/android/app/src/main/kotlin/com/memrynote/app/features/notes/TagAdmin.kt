package com.memrynote.app.features.notes

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.core.PrivateLocalDevice
import com.memrynote.core.SecureStore
import com.memrynote.core.TagItem
import com.memrynote.core.Vault
import kotlinx.coroutines.CancellationException

sealed interface TagAdminResult<out T> {
    data class Success<T>(val value: T) : TagAdminResult<T>

    data class Failure(val error: UserFacingError) : TagAdminResult<Nothing>
}

interface TagAdmin {
    suspend fun tagList(): TagAdminResult<List<TagItem>>

    suspend fun renameTag(old: String, new: String): TagAdminResult<UInt>

    suspend fun mergeTag(source: String, target: String): TagAdminResult<UInt>

    suspend fun deleteTag(tag: String): TagAdminResult<UInt>

    suspend fun setTagColor(tag: String, color: String): TagAdminResult<Unit>

    suspend fun setTagIcon(tag: String, icon: String?): TagAdminResult<Unit>
}

@Suppress("LongParameterList")
class CoreTagAdmin(
    private val vault: Vault,
    private val store: SecureStore,
    private val executor: CoreExecutor,
    private val requestSync: () -> Unit,
    private val onVaultChanged: () -> Unit = {},
    private val mapping: () -> ErrorMapping,
    private val storageLog: Log = Log.storage,
    private val privateDevice: PrivateLocalDevice? = null
) : TagAdmin {
    private fun tasks() = privateDevice?.tasks(vault) ?: vault.tasks(store)

    override suspend fun tagList(): TagAdminResult<List<TagItem>> = read { tasks().tagList() }

    override suspend fun renameTag(old: String, new: String): TagAdminResult<UInt> =
        write { tasks().renameTag(oldName = old, newName = new) }

    override suspend fun mergeTag(source: String, target: String): TagAdminResult<UInt> =
        write { tasks().mergeTag(source = source, target = target) }

    override suspend fun deleteTag(tag: String): TagAdminResult<UInt> = write { tasks().deleteTag(tag = tag) }

    override suspend fun setTagColor(tag: String, color: String): TagAdminResult<Unit> =
        write { tasks().setTagColor(tag = tag, color = color) }

    override suspend fun setTagIcon(tag: String, icon: String?): TagAdminResult<Unit> =
        write { tasks().setTagIcon(tag = tag, icon = icon) }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun <T> read(block: () -> T): TagAdminResult<T> = try {
        TagAdminResult.Success(executor.run(block))
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping().userFacing(error)
        storageLog.error("a tag operation failed", LogDetail.Code(mapped.code))
        TagAdminResult.Failure(mapped)
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun <T> write(block: () -> T): TagAdminResult<T> = try {
        val result = executor.run(block)
        onVaultChanged()
        requestSync()
        TagAdminResult.Success(result)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping().userFacing(error)
        storageLog.error("a tag operation failed", LogDetail.Code(mapped.code))
        TagAdminResult.Failure(mapped)
    }
}
