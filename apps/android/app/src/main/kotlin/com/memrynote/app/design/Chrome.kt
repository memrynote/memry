package com.memrynote.app.design

import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics

@Composable
fun SheetConfirmButton(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    FilledIconButton(
        onClick = onClick,
        enabled = enabled,
        modifier =
            modifier.sizeIn(
                minWidth = Tokens.Size.minimumHitArea,
                minHeight = Tokens.Size.minimumHitArea
            ),
        colors =
            IconButtonDefaults.filledIconButtonColors(
                containerColor = Tokens.Tint.base.color,
                contentColor = Tokens.Tint.foreground.color,
                disabledContainerColor = Tokens.Canvas.surfaceActive.color,
                disabledContentColor = Tokens.Text.secondary.color
            )
    ) {
        Icon(
            imageVector = MemryIcons.check,
            contentDescription = label
        )
    }
}

@Composable
fun FloatingAddButton(
    label: String,
    clickLabel: String,
    tag: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    FloatingActionButton(
        onClick = onClick,
        modifier =
            modifier
                .sizeIn(
                    minWidth = Tokens.Size.minimumHitArea,
                    minHeight = Tokens.Size.minimumHitArea
                )
                .testTag(tag)
                .semantics {
                    onClick(label = clickLabel, action = null)
                },
        containerColor = MaterialTheme.colorScheme.primaryContainer,
        contentColor = MaterialTheme.colorScheme.onPrimaryContainer
    ) {
        Icon(
            imageVector = MemryIcons.add,
            contentDescription = label
        )
    }
}
