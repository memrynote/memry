package com.memrynote.app.core

import com.memrynote.app.R
import com.memrynote.core.SyncException

internal fun ErrorMapping.mapSyncError(error: SyncException): UserFacingError = when (error) {
    is SyncException.Api -> userFacing(error.source)

    is SyncException.Storage -> userFacing(error.source)

    is SyncException.SecureStore -> userFacing(error.source)

    is SyncException.Crypto -> userFacing(error.source)

    is SyncException.Auth -> userFacing(error.source)

    is SyncException.Locked ->
        copy(
            ErrorCode("sync.locked"),
            strings.get(R.string.error_sync_locked_title, device.noun),
            strings.get(R.string.error_sync_locked_guidance, device.noun)
        )

    is SyncException.UnknownNote ->
        copy(
            ErrorCode("sync.unknownNote"),
            strings.get(R.string.error_sync_unknown_note_title),
            strings.get(R.string.error_sync_unknown_note_guidance)
        )

    is SyncException.AttachmentUnverified ->
        copy(
            ErrorCode("sync.attachmentUnverified"),
            strings.get(R.string.error_sync_attachment_unverified_title),
            strings.get(R.string.error_sync_attachment_unverified_guidance)
        )

    is SyncException.AttachmentCorrupt ->
        copy(
            ErrorCode("sync.attachmentCorrupt"),
            strings.get(R.string.error_sync_attachment_corrupt_title),
            strings.get(R.string.error_sync_attachment_corrupt_guidance),
            UserFacingError.Recourse.RETRY
        )

    is SyncException.UnsupportedCryptoVersion ->
        copy(
            ErrorCode("sync.unsupportedCryptoVersion"),
            strings.get(R.string.error_sync_unsupported_crypto_version_title),
            strings.get(R.string.error_sync_unsupported_crypto_version_guidance)
        )
}
