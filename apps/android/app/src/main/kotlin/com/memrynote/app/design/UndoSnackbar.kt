package com.memrynote.app.design

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow

private const val MAX_SNACKBAR_LINES = 3

@Composable
fun UndoSnackbarHost(hostState: SnackbarHostState, tag: String, modifier: Modifier = Modifier) {
    SnackbarHost(
        hostState = hostState,
        modifier = modifier
    ) { data ->
        val actionLabel = data.visuals.actionLabel
        Snackbar(
            modifier = Modifier.padding(Tokens.Space.inset).testTag(tag),
            containerColor = MaterialTheme.colorScheme.inverseSurface,
            contentColor = MaterialTheme.colorScheme.inverseOnSurface,
            action =
                if (actionLabel != null) {
                    {
                        TextButton(
                            onClick = { data.performAction() },
                            modifier =
                                Modifier
                                    .sizeIn(
                                        minWidth = Tokens.Size.minimumHitArea,
                                        minHeight = Tokens.Size.minimumHitArea
                                    )
                                    .testTag("$tag.undo"),
                            colors =
                                ButtonDefaults.textButtonColors(
                                    contentColor = MaterialTheme.colorScheme.inversePrimary
                                )
                        ) {
                            Text(
                                text = actionLabel,
                                style = Tokens.Typography.supporting.style.copy(fontWeight = FontWeight.SemiBold)
                            )
                        }
                    }
                } else {
                    null
                }
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    imageVector = MemryIcons.checkCircle,
                    contentDescription = null,
                    tint = Tokens.Task.complete.resolve(dark = true)
                )
                Text(
                    text = data.visuals.message,
                    style = Tokens.Typography.supporting.style,
                    color = MaterialTheme.colorScheme.inverseOnSurface,
                    maxLines = MAX_SNACKBAR_LINES,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.testTag("$tag.message")
                )
            }
        }
    }
}

suspend fun SnackbarHostState.showUndo(
    message: String,
    undoLabel: String,
    duration: SnackbarDuration = SnackbarDuration.Long
): Boolean = showSnackbar(
    message = message,
    actionLabel = undoLabel,
    duration = duration
) == SnackbarResult.ActionPerformed
