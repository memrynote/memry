package com.memrynote.app.features.notes.page

import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.app.features.notes.blocks.AttachmentIntegrityCache
import com.memrynote.app.features.settings.AttachmentDownload
import com.memrynote.app.features.sync.AttachmentFetchState
import com.memrynote.app.features.sync.VaultFilling
import com.memrynote.app.features.sync.openedPath
import com.memrynote.app.seams.PathReachability
import com.memrynote.core.BlockAttachment
import com.memrynote.core.CachedAttachment
import com.memrynote.core.Reachable
import java.io.File
import kotlinx.coroutines.CancellationException

data class NoteCoverToneSample(val tone: NoteCoverTone, val focus: Int)

internal data class CoverLoadResult(
    val picture: NoteCoverPicture,
    val provisional: NoteCoverBinding?,
    val clearTone: Boolean = false
)

internal object NoteCoverLoader {
    @Suppress("LongParameterList")
    suspend fun loadPicture(
        cover: NoteCoverValue,
        noteId: String,
        reader: NotesReading,
        filler: VaultFilling?,
        reachability: (() -> Reachable)?,
        imagesDir: File?,
        integrityCache: AttachmentIntegrityCache,
        mapping: ErrorMapping?,
        keptOnReload: NoteCoverPicture?,
        provisional: NoteCoverBinding?
    ): CoverLoadResult = when (val kind = cover.kind) {
        is NoteCoverValue.Kind.Wash -> CoverLoadResult(NoteCoverPicture.Pending, null, clearTone = true)

        is NoteCoverValue.Kind.Image ->
            when (val source = NoteCoverSource.of(kind.ref, noteId)) {
                is NoteCoverSource.Remote -> CoverLoadResult(NoteCoverPicture.Remote(source.url), null)

                is NoteCoverSource.Attachment -> {
                    val req =
                        CoverResolveRequest(
                            owners = source.owners,
                            url = source.url,
                            reader = reader,
                            filler = filler,
                            reachability = reachability,
                            imagesDir = imagesDir,
                            integrityCache = integrityCache,
                            mapping = mapping
                        )
                    val read = resolveAttachment(req, fetching = true, naming = true)
                    val (pic, prov) = NoteCoverRead.settle(read, keptOnReload, provisional)
                    CoverLoadResult(pic, prov)
                }

                null -> CoverLoadResult(NoteCoverPicture.Missing, null)
            }
    }

    private suspend fun resolveAttachment(
        req: CoverResolveRequest,
        fetching: Boolean,
        naming: Boolean
    ): NoteCoverRead? {
        val bound = readBinding(req) ?: return null
        return when (val attached = bound.attachment) {
            is BlockAttachment.Bound -> resolveBound(req, bound, attached.attachment, fetching)

            BlockAttachment.Unknown -> resolveUnknown(req, bound, fetching, naming)

            is BlockAttachment.Remote, is BlockAttachment.Ambiguous ->
                NoteCoverRead(picture = NoteCoverPicture.Missing, binding = bound)
        }
    }

    private suspend fun resolveUnknown(
        req: CoverResolveRequest,
        bound: NoteCoverBinding,
        fetching: Boolean,
        naming: Boolean
    ): NoteCoverRead? {
        val canName = fetching && naming && req.filler != null
        val named = canName && nameCoverOwners(req.owners, req.filler, req.reachability, req.mapping)
        return if (named) {
            resolveAttachment(req, fetching = true, naming = false)
        } else {
            NoteCoverRead(picture = NoteCoverPicture.Unbound, binding = bound)
        }
    }

    private suspend fun resolveBound(
        req: CoverResolveRequest,
        bound: NoteCoverBinding,
        attachment: CachedAttachment,
        fetching: Boolean
    ): NoteCoverRead? {
        val intact = req.integrityCache.verifyAsync(attachment, req.imagesDir)
        val dir = req.imagesDir
        return when {
            intact != null && dir != null ->
                NoteCoverRead(picture = NoteCoverPicture.Local(File(dir, intact)), binding = bound)

            !fetching || req.filler == null ->
                NoteCoverRead(picture = NoteCoverPicture.Waiting, binding = bound)

            else -> fetchAndResolve(req, bound, attachment.attachmentId)
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun fetchAndResolve(
        req: CoverResolveRequest,
        bound: NoteCoverBinding,
        attachmentId: String
    ): NoteCoverRead? {
        val activeFiller = req.filler
        val path = AttachmentDownload.openedPath(req.reachability?.invoke() ?: PathReachability.UNKNOWN_PATH)
        if (activeFiller == null || path == Reachable.OFFLINE) {
            return NoteCoverRead(NoteCoverPicture.Waiting, bound)
        }
        val outcome =
            try {
                val summary = activeFiller.fetchAttachment(attachmentId = attachmentId, reachable = path)
                if (summary.downloaded) {
                    activeFiller.signals.emitAttachmentLanded()
                    null
                } else {
                    NoteCoverRead(NoteCoverPicture.Waiting, bound)
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Throwable) {
                failedCoverRead(error, bound, req.mapping)
            }
        return outcome ?: resolveAttachment(req, fetching = false, naming = false)
    }

    private fun failedCoverRead(error: Throwable, bound: NoteCoverBinding, mapping: ErrorMapping?): NoteCoverRead {
        val mapped = mapping?.userFacing(error)
        return if (mapped != null) {
            Log.sync.error("a cover could not be fetched", LogDetail.Code(mapped.code))
            val asks = AttachmentFetchState.Failed(mapped).asksOnSync
            NoteCoverRead(if (asks) NoteCoverPicture.Waiting else NoteCoverPicture.Missing, bound)
        } else {
            Log.sync.error("a cover could not be fetched")
            NoteCoverRead(NoteCoverPicture.Missing, bound)
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun readBinding(req: CoverResolveRequest): NoteCoverBinding? = try {
        NoteCoverSource.binding(owners = req.owners, url = req.url, reader = req.reader)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        val code = req.mapping?.userFacing(error)?.code
        if (code != null) {
            Log.storage.error("a cover could not be resolved", LogDetail.Code(code))
        } else {
            Log.storage.error("a cover could not be resolved")
        }
        null
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun nameCoverOwners(
        owners: List<String>,
        filler: VaultFilling,
        reachability: (() -> Reachable)?,
        mapping: ErrorMapping?
    ): Boolean {
        val path = AttachmentDownload.openedPath(reachability?.invoke() ?: PathReachability.UNKNOWN_PATH)
        if (path == Reachable.OFFLINE) return false
        var named = false
        for (owner in owners) {
            try {
                if (filler.fetchNoteManifests(owner) > 0u) named = true
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Throwable) {
                val code = mapping?.userFacing(error)?.code
                if (code != null) {
                    Log.sync.error("a cover could not be named", LogDetail.Code(code))
                } else {
                    Log.sync.error("a cover could not be named")
                }
            }
        }
        return named
    }
}

private data class CoverResolveRequest(
    val owners: List<String>,
    val url: String,
    val reader: NotesReading,
    val filler: VaultFilling?,
    val reachability: (() -> Reachable)?,
    val imagesDir: File?,
    val integrityCache: AttachmentIntegrityCache,
    val mapping: ErrorMapping?
)
