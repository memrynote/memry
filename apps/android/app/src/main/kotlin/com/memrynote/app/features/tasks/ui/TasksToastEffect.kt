package com.memrynote.app.features.tasks.ui

import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.type
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.features.tasks.store.TasksStore

fun isUndoKeyEvent(event: KeyEvent): Boolean {
    val hasModifier = event.isCtrlPressed || event.isMetaPressed
    return event.type == KeyEventType.KeyDown && event.key == Key.Z && hasModifier && !event.isShiftPressed
}

@Composable
fun TasksToastEffect(store: TasksStore, hostState: SnackbarHostState) {
    val toast by store.toast.collectAsStateWithLifecycle()
    val undoLabel = stringResource(R.string.tasks_undo)
    val resolvedMessage = toast?.message?.resolve()

    LaunchedEffect(toast, resolvedMessage, undoLabel) {
        val active = toast ?: return@LaunchedEffect
        val message = resolvedMessage ?: return@LaunchedEffect
        val canUndo = store.toastUndoFor(active) != null
        val actionLabel = if (canUndo) undoLabel else null
        hostState.currentSnackbarData?.dismiss()
        val result =
            hostState.showSnackbar(
                message = message,
                actionLabel = actionLabel,
                duration = SnackbarDuration.Short
            )
        if (result == SnackbarResult.ActionPerformed && canUndo) {
            store.undoFromToast(viaKeyboard = false)
        } else {
            store.dismissToast(active)
        }
    }
}
