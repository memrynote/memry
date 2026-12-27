package com.memrynote.app.features.sync

import com.memrynote.app.core.UserFacingError
import com.memrynote.app.features.settings.AttachmentDownload
import com.memrynote.core.Reachable

fun AttachmentDownload.backgroundPath(observed: Reachable): Reachable {
    if (observed == Reachable.OFFLINE) return Reachable.OFFLINE
    return when (this) {
        AttachmentDownload.ALWAYS -> Reachable.WIFI
        AttachmentDownload.WIFI -> observed
        AttachmentDownload.NEVER -> Reachable.OFFLINE
    }
}

fun AttachmentDownload.Companion.openedPath(observed: Reachable): Reachable =
    if (observed == Reachable.OFFLINE) Reachable.OFFLINE else Reachable.WIFI

sealed interface AttachmentFetchState {
    data object Downloading : AttachmentFetchState

    data class Failed(val error: UserFacingError) : AttachmentFetchState

    val asksOnSync: Boolean
        get() = this is Failed && error.recourse == UserFacingError.Recourse.RETRY_LATER
}
