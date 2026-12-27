package com.memrynote.app.features.sync

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.Tokens
import com.memrynote.core.AttachmentRefusal
import com.memrynote.core.QueuedAttachmentNews
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

data class AttachmentRefusalAlert(
    val vaultId: String,
    val attachmentId: String,
    val noteId: String,
    val noteTitle: String,
    val refusal: AttachmentRefusal,
    val status: UShort
) {
    val offersFreeUpSpace: Boolean
        get() = refusal == AttachmentRefusal.STORAGE_FULL
}

class AttachmentRefusals {
    private val lock = Any()
    private val _pending = MutableStateFlow<List<AttachmentRefusalAlert>>(emptyList())
    val pending: StateFlow<List<AttachmentRefusalAlert>> = _pending.asStateFlow()

    fun shown(vaultId: String?): AttachmentRefusalAlert? =
        if (vaultId == null) null else _pending.value.firstOrNull { it.vaultId == vaultId }

    fun absorb(news: List<QueuedAttachmentNews>, vaultId: String) {
        if (news.isEmpty()) return
        synchronized(lock) {
            val updated = _pending.value.toMutableList()
            for (item in news) {
                when (item) {
                    is QueuedAttachmentNews.Refused -> {
                        val alert =
                            AttachmentRefusalAlert(
                                vaultId = vaultId,
                                attachmentId = item.attachmentId,
                                noteId = item.noteId,
                                noteTitle = item.noteTitle,
                                refusal = item.refusal,
                                status = item.status
                            )
                        val index = updated.indexOfFirst { it.attachmentId == item.attachmentId }
                        if (index >= 0) {
                            updated[index] = alert
                        } else {
                            updated.add(alert)
                        }
                    }

                    is QueuedAttachmentNews.Uploaded -> {
                        updated.removeAll { it.attachmentId == item.attachmentId }
                    }
                }
            }
            _pending.value = updated.toList()
        }
    }

    fun dismiss(attachmentId: String) {
        synchronized(lock) {
            val current = _pending.value
            if (current.none { it.attachmentId == attachmentId }) return
            _pending.value = current.filterNot { it.attachmentId == attachmentId }
        }
    }
}

@Composable
fun AttachmentRefusalHost(
    refusals: AttachmentRefusals,
    vaultId: String,
    deviceNoun: String,
    onOpenNote: (String) -> Unit,
    onFreeUpSpace: () -> Unit
) {
    val pending by refusals.pending.collectAsStateWithLifecycle()
    val shown = pending.firstOrNull { it.vaultId == vaultId } ?: return
    AttachmentRefusalDialog(
        alert = shown,
        deviceNoun = deviceNoun,
        onOpenNote = {
            refusals.dismiss(shown.attachmentId)
            onOpenNote(shown.noteId)
        },
        onFreeUpSpace = {
            refusals.dismiss(shown.attachmentId)
            onFreeUpSpace()
        },
        onDismiss = { refusals.dismiss(shown.attachmentId) }
    )
}

@Composable
fun AttachmentRefusalDialog(
    alert: AttachmentRefusalAlert,
    deviceNoun: String,
    onOpenNote: () -> Unit,
    onFreeUpSpace: () -> Unit,
    onDismiss: () -> Unit
) {
    val noteName = alert.noteTitle.ifEmpty { stringResource(R.string.sync_refusal_untitled) }
    val title = stringResource(R.string.sync_refusal_title, noteName)
    val message = attachmentRefusalMessage(alert, deviceNoun)
    val buttonColors = ButtonDefaults.textButtonColors(contentColor = Tokens.Text.tint.color)

    AlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.testTag("sync.refusalDialog"),
        containerColor = Tokens.Canvas.surface.color,
        titleContentColor = Tokens.Text.primary.color,
        textContentColor = Tokens.Text.secondary.color,
        title = {
            Text(
                text = title,
                style = Tokens.Typography.heading.style
            )
        },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
            ) {
                Text(
                    text = message,
                    style = Tokens.Typography.body.style
                )
            }
        },
        confirmButton = {
            TextButton(
                onClick = onOpenNote,
                colors = buttonColors,
                modifier = Modifier.testTag("sync.refusalDialog.openNote")
            ) {
                Text(text = stringResource(R.string.sync_refusal_open_note))
            }
        },
        dismissButton = {
            Column {
                if (alert.offersFreeUpSpace) {
                    TextButton(
                        onClick = onFreeUpSpace,
                        colors = buttonColors,
                        modifier = Modifier.testTag("sync.refusalDialog.freeUpSpace")
                    ) {
                        Text(text = stringResource(R.string.sync_refusal_free_up_space))
                    }
                }
                TextButton(
                    onClick = onDismiss,
                    colors = buttonColors,
                    modifier = Modifier.testTag("sync.refusalDialog.dismiss")
                ) {
                    Text(text = stringResource(R.string.sync_refusal_dismiss))
                }
            }
        }
    )
}

@Composable
private fun attachmentRefusalMessage(alert: AttachmentRefusalAlert, deviceNoun: String): String = when (alert.refusal) {
    AttachmentRefusal.STORAGE_FULL -> stringResource(R.string.sync_refusal_storage_full, deviceNoun)

    AttachmentRefusal.TOO_LARGE -> stringResource(R.string.sync_refusal_too_large, deviceNoun)

    AttachmentRefusal.NOT_ALLOWED -> stringResource(R.string.sync_refusal_not_allowed, deviceNoun)

    AttachmentRefusal.REJECTED ->
        when (alert.status) {
            HTTP_PAYMENT_REQUIRED -> stringResource(R.string.sync_refusal_plan_inactive, deviceNoun)
            LOCAL_FRAME_STATUS -> stringResource(R.string.sync_refusal_local_frame, deviceNoun)
            else -> stringResource(R.string.sync_refusal_server_rejected, deviceNoun)
        }
}

private const val HTTP_PAYMENT_REQUIRED: UShort = 402u
private const val LOCAL_FRAME_STATUS: UShort = 0u
