package com.memrynote.app.features.notes.page

import com.memrynote.app.core.LogDetail
import com.memrynote.app.features.notes.NoteBundleRead
import com.memrynote.app.features.sync.VaultFilling
import com.memrynote.core.NoteReadBundle
import kotlinx.coroutines.CancellationException

@Suppress("TooGenericExceptionCaught")
internal suspend fun NotePageStore.pullBodyInternal(activeFiller: VaultFilling) {
    try {
        val summary = activeFiller.fetchNoteBody(route.id)
        syncLog.notice("fetched one note body", LogDetail.Count(summary.updates.toInt()))
        setFetch(if (summary.stopped) BodyFetch.Incomplete else BodyFetch.Idle)
    } catch (cancelled: CancellationException) {
        setFetch(BodyFetch.Idle)
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping().userFacing(error)
        syncLog.error("a note body could not be fetched", LogDetail.Code(mapped.code))
        setFetch(BodyFetch.Failed(mapped))
        return
    }
    if (phase.value is NotePhase.Ready) {
        setBlocksWalked(false)
        loadInternal(quietly = true, refreshVault = false)
    } else {
        loadInternal(quietly = false, refreshVault = false)
    }
}

internal suspend fun NotePageStore.refreshBinaryFileInternal(shownFileId: String, stale: Boolean): Boolean {
    if (stale) {
        loadInternal(quietly = true, refreshVault = true)
        val updatedFileId = file.value?.attachmentId
        if (updatedFileId != null && updatedFileId != shownFileId) {
            setFileFetch(BodyFetch.Idle)
        }
    }
    if (fileFetch.value == BodyFetch.Idle) fetchFile()
    return stale
}

internal suspend fun NotePageStore.refreshTextNoteInternal(initialStale: Boolean): Boolean {
    val currentReady = phase.value as? NotePhase.Ready
    return if (currentReady != null && !currentReady.detail.body.present) {
        if (fetch.value == BodyFetch.Idle) {
            fetchBody()
            true
        } else {
            false
        }
    } else {
        val pulled = if (currentReady != null) pullPresentBodyIfNeeded() else false
        val stale = initialStale || pulled
        if (stale) loadInternal(quietly = true, refreshVault = true)
        stale
    }
}

@Suppress("TooGenericExceptionCaught")
private suspend fun NotePageStore.pullPresentBodyIfNeeded(): Boolean {
    val activeFiller = filler
    if (activeFiller == null || fetch.value == BodyFetch.Fetching) return false
    return try {
        val pulled = activeFiller.fetchNoteBody(route.id)
        pulled.updates > 0u || pulled.baselines > 0u
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Throwable) {
        syncLog.debug("a note body could not be pulled")
        false
    }
}

internal suspend fun NotePageStore.loadInternal(quietly: Boolean, refreshVault: Boolean) {
    hasLoaded = true
    if (!quietly) {
        setPhase(NotePhase.Loading)
        setBlocksWalked(false)
    }
    val handled = tryLoadBundle(refreshVault)
    if (!handled) {
        loadUnbundled(refreshVault)
    }
}

@Suppress("TooGenericExceptionCaught")
private suspend fun NotePageStore.tryLoadBundle(refreshVault: Boolean): Boolean = try {
    when (val bundled = reader.openBundle(route.id)) {
        is NoteBundleRead.Loaded -> {
            applyBundle(bundled.bundle)
            refreshVaultListsIfNeeded(force = refreshVault)
            true
        }

        NoteBundleRead.Missing -> {
            storageLog.info("a note route resolved to no note")
            setPhase(NotePhase.Missing)
            true
        }

        NoteBundleRead.Unsupported -> false
    }
} catch (cancelled: CancellationException) {
    if (phase.value == NotePhase.Loading) hasLoaded = false
    throw cancelled
} catch (error: Throwable) {
    val mapped = mapping().userFacing(error)
    storageLog.error("this note could not be read", LogDetail.Code(mapped.code))
    hasLoaded = false
    setPhase(NotePhase.Unreadable(mapped))
    true
}

@Suppress("TooGenericExceptionCaught")
private suspend fun NotePageStore.loadUnbundled(refreshVault: Boolean) {
    val detail =
        try {
            reader.read(route.id)
        } catch (cancelled: CancellationException) {
            if (phase.value == NotePhase.Loading) hasLoaded = false
            throw cancelled
        } catch (error: Throwable) {
            val mapped = mapping().userFacing(error)
            storageLog.error("this note could not be read", LogDetail.Code(mapped.code))
            hasLoaded = false
            setPhase(NotePhase.Unreadable(mapped))
            return
        }
    if (detail == null) {
        storageLog.info("a note route resolved to no note")
        setPhase(NotePhase.Missing)
    } else {
        storageLog.info("read one note")
        loadFileQuietly()
        setPhase(NotePhase.Ready(detail))
        loadBlocksInternal(detail.body.present)
        loadMetadataInternal()
        refreshVaultListsIfNeeded(force = refreshVault)
    }
}

private fun NotePageStore.applyBundle(bundle: NoteReadBundle) {
    storageLog.info("read one note")
    setFile(bundle.file)
    setPhase(NotePhase.Ready(bundle.detail))
    setBlocks(bundle.blocks)
    setBlocksWalked(true)
    setBlocksRead(bundle.detail.body.present)
    setTables(bundle.tables)
    setComments(bundle.comments)
    setMetadata(bundle.metadata)
    setAttachments(bundle.attachments)
    setTaskCards(bundle.taskCards)
}

@Suppress("TooGenericExceptionCaught")
private suspend fun NotePageStore.loadBlocksInternal(bodyPresent: Boolean) {
    try {
        setBlocks(reader.blocks(route.id).orEmpty())
    } catch (cancelled: CancellationException) {
        hasLoaded = blocksWalked.value
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping().userFacing(error)
        storageLog.error("this note's blocks could not be walked", LogDetail.Code(mapped.code))
        setBlocks(emptyList())
    }
    setBlocksWalked(true)
    setBlocksRead(bodyPresent)
    val current = blocks.value
    setTables(readTables(current))
    setAttachments(readAttachments(current))
    setComments(readComments())
    setTaskCards(readTaskCards(current))
}

@Suppress("TooGenericExceptionCaught")
private suspend fun NotePageStore.loadMetadataInternal() {
    try {
        setMetadata(reader.metadata(route.id))
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping().userFacing(error)
        storageLog.error("this note's tags and properties could not be read", LogDetail.Code(mapped.code))
        setMetadata(null)
    }
}

@Suppress("TooGenericExceptionCaught")
private suspend fun NotePageStore.refreshVaultListsIfNeeded(force: Boolean) {
    if (force || !vaultNotesLoaded) {
        try {
            applyVaultNotes(reader.list())
            vaultNotesLoaded = true
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Throwable) {
            storageLog.error("the vault's notes could not be listed for linking")
            applyVaultNotes(emptyList())
            vaultNotesLoaded = true
        }
    }
    if (force || !vaultTagsLoaded) {
        try {
            applyVaultTags(reader.tags())
            vaultTagsLoaded = true
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Throwable) {
            storageLog.error("the vault's tag colours could not be read")
        }
    }
}
