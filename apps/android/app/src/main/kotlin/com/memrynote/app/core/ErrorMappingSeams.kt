package com.memrynote.app.core

import com.memrynote.app.R
import com.memrynote.core.BackgroundException
import com.memrynote.core.CaptureException
import com.memrynote.core.NotificationException
import com.memrynote.core.SecureStoreException
import com.memrynote.core.StorageException
import com.memrynote.core.TransportException

internal fun ErrorMapping.mapSecureStoreError(error: SecureStoreException): UserFacingError = when (error) {
    is SecureStoreException.Locked ->
        copy(
            ErrorCode("secureStore.locked"),
            strings.get(R.string.error_secure_store_locked_title, device.noun),
            strings.get(R.string.error_secure_store_locked_guidance, device.noun),
            UserFacingError.Recourse.RETRY_LATER
        )

    is SecureStoreException.Denied ->
        copy(
            ErrorCode("secureStore.denied"),
            strings.get(R.string.error_secure_store_denied_title),
            strings.get(R.string.error_secure_store_denied_guidance, device.noun),
            UserFacingError.Recourse.RETRY
        )

    is SecureStoreException.Failed ->
        copy(
            ErrorCode("secureStore.failed"),
            strings.get(R.string.error_secure_store_failed_title),
            strings.get(R.string.error_secure_store_failed_guidance),
            UserFacingError.Recourse.RETRY
        )
}

@Suppress("LongMethod")
internal fun ErrorMapping.mapStorageError(error: StorageException): UserFacingError = when (error) {
    is StorageException.NotOpen ->
        copy(
            ErrorCode("storage.notOpen"),
            strings.get(R.string.error_storage_not_open_title),
            strings.get(R.string.error_storage_not_open_guidance),
            UserFacingError.Recourse.RETRY
        )

    is StorageException.Migration ->
        copy(
            ErrorCode("storage.migration"),
            strings.get(R.string.error_storage_migration_title),
            strings.get(R.string.error_storage_migration_guidance)
        )

    is StorageException.MissingFts5 ->
        copy(
            ErrorCode("storage.missingFts5"),
            strings.get(R.string.error_storage_missing_fts5_title),
            strings.get(R.string.error_storage_missing_fts5_guidance)
        )

    is StorageException.IndexRebuildRequired ->
        copy(
            ErrorCode("storage.indexRebuildRequired"),
            strings.get(R.string.error_storage_index_rebuild_required_title),
            strings.get(R.string.error_storage_index_rebuild_required_guidance),
            UserFacingError.Recourse.RETRY_LATER
        )

    is StorageException.Corrupt ->
        copy(
            ErrorCode("storage.corrupt"),
            strings.get(R.string.error_storage_corrupt_title),
            strings.get(R.string.error_storage_corrupt_guidance)
        )

    is StorageException.ForeignSchema ->
        copy(
            ErrorCode("storage.foreignSchema"),
            strings.get(R.string.error_storage_foreign_schema_title),
            strings.get(R.string.error_storage_foreign_schema_guidance)
        )

    is StorageException.OutOfSpace ->
        copy(
            ErrorCode("storage.outOfSpace"),
            strings.get(R.string.error_storage_out_of_space_title, device.noun),
            strings.get(R.string.error_storage_out_of_space_guidance),
            UserFacingError.Recourse.RETRY
        )

    is StorageException.Failed ->
        copy(
            ErrorCode("storage.failed"),
            strings.get(R.string.error_storage_failed_title),
            strings.get(R.string.error_storage_failed_guidance),
            UserFacingError.Recourse.RETRY
        )

    is StorageException.NotFound ->
        copy(
            ErrorCode("storage.notFound"),
            strings.get(R.string.error_storage_not_found_title),
            strings.get(R.string.error_storage_not_found_guidance)
        )

    is StorageException.Invalid ->
        copy(
            ErrorCode("storage.invalid"),
            strings.get(R.string.error_storage_invalid_title),
            strings.get(R.string.error_storage_invalid_guidance)
        )
}

internal fun ErrorMapping.mapTransportError(error: TransportException): UserFacingError = when (error) {
    is TransportException.Offline ->
        copy(
            ErrorCode("transport.offline"),
            strings.get(R.string.error_transport_offline_title),
            strings.get(R.string.error_transport_offline_guidance, device.noun),
            UserFacingError.Recourse.RETRY_LATER
        )

    is TransportException.Timeout ->
        copy(
            ErrorCode("transport.timeout"),
            strings.get(R.string.error_transport_timeout_title),
            strings.get(R.string.error_transport_timeout_guidance),
            UserFacingError.Recourse.RETRY
        )

    is TransportException.Tls ->
        copy(
            ErrorCode("transport.tls"),
            strings.get(R.string.error_transport_tls_title),
            strings.get(R.string.error_transport_tls_guidance)
        )

    is TransportException.Cancelled ->
        copy(
            ErrorCode("transport.cancelled"),
            strings.get(R.string.error_transport_cancelled_title),
            guidance = null,
            recourse = UserFacingError.Recourse.RETRY,
            visible = false
        )

    is TransportException.Failed ->
        copy(
            ErrorCode("transport.failed"),
            strings.get(R.string.error_transport_failed_title),
            strings.get(R.string.error_transport_failed_guidance),
            UserFacingError.Recourse.RETRY
        )

    is TransportException.SocketClosed ->
        copy(
            ErrorCode("transport.socketClosed"),
            strings.get(R.string.error_transport_socket_closed_title),
            strings.get(R.string.error_transport_socket_closed_guidance, device.noun),
            UserFacingError.Recourse.RETRY_LATER
        )

    is TransportException.HandshakeRejected ->
        copy(
            ErrorCode("transport.handshakeRejected"),
            strings.get(R.string.error_transport_handshake_rejected_title),
            strings.get(R.string.error_transport_handshake_rejected_guidance, device.noun),
            UserFacingError.Recourse.RETRY_LATER
        )
}

internal fun ErrorMapping.mapCaptureError(error: CaptureException): UserFacingError = when (error) {
    is CaptureException.NotPermitted ->
        copy(
            ErrorCode("capture.notPermitted"),
            strings.get(R.string.error_capture_not_permitted_title),
            strings.get(R.string.error_capture_not_permitted_guidance)
        )

    is CaptureException.Restricted ->
        copy(
            ErrorCode("capture.restricted"),
            strings.get(R.string.error_capture_restricted_title, device.noun),
            strings.get(R.string.error_capture_restricted_guidance)
        )

    is CaptureException.Cancelled ->
        copy(
            ErrorCode("capture.cancelled"),
            strings.get(R.string.error_capture_cancelled_title),
            guidance = null,
            recourse = UserFacingError.Recourse.RETRY,
            visible = false
        )

    is CaptureException.Failed ->
        copy(
            ErrorCode("capture.failed"),
            strings.get(R.string.error_capture_failed_title),
            strings.get(R.string.error_capture_failed_guidance),
            UserFacingError.Recourse.RETRY
        )
}

internal fun ErrorMapping.mapNotificationError(error: NotificationException): UserFacingError = when (error) {
    is NotificationException.NotPermitted ->
        copy(
            ErrorCode("notification.notPermitted"),
            strings.get(R.string.error_notification_not_permitted_title),
            strings.get(R.string.error_notification_not_permitted_guidance)
        )

    is NotificationException.LimitReached ->
        copy(
            ErrorCode("notification.limitReached"),
            strings.get(R.string.error_notification_limit_reached_title),
            strings.get(R.string.error_notification_limit_reached_guidance)
        )

    is NotificationException.Failed ->
        copy(
            ErrorCode("notification.failed"),
            strings.get(R.string.error_notification_failed_title),
            strings.get(R.string.error_notification_failed_guidance),
            UserFacingError.Recourse.RETRY
        )
}

internal fun ErrorMapping.mapBackgroundError(error: BackgroundException): UserFacingError = when (error) {
    is BackgroundException.Unavailable ->
        copy(
            ErrorCode("background.unavailable"),
            strings.get(R.string.error_background_unavailable_title),
            strings.get(R.string.error_background_unavailable_guidance)
        )

    is BackgroundException.Failed ->
        copy(
            ErrorCode("background.failed"),
            strings.get(R.string.error_background_failed_title),
            strings.get(R.string.error_background_failed_guidance),
            UserFacingError.Recourse.RETRY_LATER
        )
}
