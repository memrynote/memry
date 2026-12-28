package com.memrynote.app.features.sync

import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.features.settings.AttachmentDownload
import com.memrynote.core.AttachmentFailureReason
import com.memrynote.core.Reachable
import com.memrynote.core.SyncException
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CancellationException

@Suppress("LongParameterList")
class AttachmentRedriver(
    private val filler: VaultFilling,
    private val reachability: () -> Reachable,
    private val downloadSetting: () -> AttachmentDownload,
    private val requestSync: () -> Unit,
    private val signals: VaultSignals,
    private val mapping: ErrorMapping,
    private val log: Log = Log.sync
) {
    private val running = AtomicBoolean(false)

    suspend fun redrive() {
        val observed = reachability()
        if (observed == Reachable.OFFLINE || !running.compareAndSet(false, true)) return
        try {
            val notesPath = downloadSetting().backgroundPath(observed)
            if (notesPath != Reachable.OFFLINE) {
                redriveNoteAttachments(notesPath)
            }
            syncInboxFiles(observed)
        } finally {
            running.set(false)
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun redriveNoteAttachments(reachable: Reachable) {
        try {
            val summary = filler.redriveAttachments(reachable)
            if (summary.downloaded > 0u) {
                log.info("attachment redrive downloaded", LogDetail.Count(summary.downloaded.toInt()))
                signals.emitAttachmentLanded()
            }
            for (failure in summary.failures) {
                log.error("attachment redrive failed", LogDetail.Code(codeFor(failure.reason)))
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: SyncException.Locked) {
            log.info("attachment redrive waits for unlock")
        } catch (error: Throwable) {
            log.error("attachment redrive refused", LogDetail.Code(mapping.userFacing(error).code))
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun syncInboxFiles(reachable: Reachable) {
        try {
            val summary = filler.syncInboxAttachments(reachable)
            if (summary.uploaded > 0u) {
                log.info("inbox files uploaded", LogDetail.Count(summary.uploaded.toInt()))
                requestSync()
            }
            if (summary.downloaded > 0u) {
                log.info("inbox files downloaded", LogDetail.Count(summary.downloaded.toInt()))
                signals.emitInboxFilesDownloaded()
            }
            if (summary.failed > 0u) {
                log.error("inbox file sync failed", LogDetail.Count(summary.failed.toInt()))
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: SyncException.Locked) {
            log.info("inbox file sync waits for unlock")
        } catch (error: Throwable) {
            log.error("inbox file sync refused", LogDetail.Code(mapping.userFacing(error).code))
        }
    }

    companion object {
        internal fun codeFor(reason: AttachmentFailureReason): ErrorCode = when (reason) {
            AttachmentFailureReason.NOT_FOUND -> ErrorCode("attachmentRedrive.notFound")
            AttachmentFailureReason.UNVERIFIED -> ErrorCode("attachmentRedrive.unverified")
            AttachmentFailureReason.CORRUPT -> ErrorCode("attachmentRedrive.corrupt")
            AttachmentFailureReason.RATE_LIMITED -> ErrorCode("attachmentRedrive.rateLimited")
            AttachmentFailureReason.SERVER -> ErrorCode("attachmentRedrive.server")
            AttachmentFailureReason.REFUSED -> ErrorCode("attachmentRedrive.refused")
            AttachmentFailureReason.NETWORK -> ErrorCode("attachmentRedrive.network")
            AttachmentFailureReason.KEY_STORE -> ErrorCode("attachmentRedrive.keyStore")
            AttachmentFailureReason.STORAGE -> ErrorCode("attachmentRedrive.storage")
            AttachmentFailureReason.OTHER -> ErrorCode("attachmentRedrive.other")
        }
    }
}
