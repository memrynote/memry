package com.memrynote.app.features.notes.portal

import com.memrynote.app.core.Log
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.app.features.notes.page.NotePageReads
import com.memrynote.app.features.sync.VaultFilling
import com.memrynote.core.Block
import com.memrynote.core.BlockAttachment
import com.memrynote.core.PortalStatus
import com.memrynote.core.TableContent
import kotlin.coroutines.coroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.onSubscription

internal sealed interface PortalPhase {
    data object Loading : PortalPhase

    data class Ready(
        val title: String?,
        val blocks: List<Block>,
        val tables: Map<String, TableContent>,
        val attachments: Map<String, BlockAttachment>,
        val ancestry: PortalAncestry
    ) : PortalPhase

    data class Stopped(val state: PortalState, val title: String? = null) : PortalPhase
}

internal enum class PortalState(val offersSource: Boolean) {
    CYCLE(true),
    TOO_DEEP(true),
    MISSING_NOTE(false),
    MISSING_BLOCK(true),
    INVALID(false),
    SEARCH(false),
    FAILED(true)
}

internal class PortalStore(
    private val reader: NotesReading,
    private val filler: VaultFilling?,
    private val text: String,
    private val ancestry: PortalAncestry,
    private val storageLog: Log = Log.storage,
    private val syncLog: Log = Log.sync
) {
    val target = PortalFence.read(text)
    private val current = MutableStateFlow<PortalPhase>(PortalPhase.Loading)
    val phase = current.asStateFlow()
    private var pulledPass: Int? = null

    suspend fun observe(pass: Int) {
        val landed = filler?.signals?.bodyLanded
        if (landed == null || target !is PortalTarget.Source) {
            load(pass)
        } else {
            landed.onSubscription { load(pass) }.collect { load(pass) }
        }
    }

    suspend fun load(pass: Int) {
        val next =
            when (target) {
                null -> PortalPhase.Stopped(PortalState.INVALID)
                is PortalTarget.Search -> PortalPhase.Stopped(PortalState.SEARCH)
                is PortalTarget.Source -> resolve(target, pass)
            }
        coroutineContext.ensureActive()
        current.value = next
        pulledPass = pass
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun resolve(source: PortalTarget.Source, pass: Int): PortalPhase = try {
        val refusal = ancestry.refusal(source)
        if (refusal == null && pass != pulledPass) pull(source.id)
        coroutineContext.ensureActive()
        val title = reader.read(source.id)?.summary?.title
        when (refusal) {
            PortalAncestry.Refusal.CYCLE -> PortalPhase.Stopped(PortalState.CYCLE, title)
            PortalAncestry.Refusal.TOO_DEEP -> PortalPhase.Stopped(PortalState.TOO_DEEP, title)
            null -> slice(source, title)
        }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        storageLog.error("a portal could not be read")
        PortalPhase.Stopped(PortalState.FAILED)
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun pull(id: String) {
        try {
            filler?.fetchNoteBody(id)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            syncLog.debug("a portal source body could not be pulled")
        }
    }

    private suspend fun slice(source: PortalTarget.Source, title: String?): PortalPhase {
        val slice = reader.portalSlice(source.id, text)
        return when (slice.status) {
            PortalStatus.MISSING_NOTE -> PortalPhase.Stopped(PortalState.MISSING_NOTE)

            PortalStatus.MISSING_BLOCK -> PortalPhase.Stopped(PortalState.MISSING_BLOCK, title)

            PortalStatus.INVALID -> PortalPhase.Stopped(PortalState.INVALID)

            PortalStatus.OK ->
                PortalPhase.Ready(
                    title,
                    slice.blocks,
                    NotePageReads.tables(reader, source.id, slice.blocks) {
                        storageLog.error("a portal table could not be read")
                    },
                    NotePageReads.attachments(reader, source.id, slice.blocks) {
                        storageLog.error("a portal attachment could not be resolved")
                    },
                    ancestry.descending(source)
                )
        }
    }
}
