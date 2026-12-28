package com.memrynote.app.design

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp

private val EMPTY_STATE_ICON_SIZE = 32.dp

@Composable
fun EmptyState(
    icon: ImageVector,
    title: String,
    body: String,
    modifier: Modifier = Modifier,
    action: (@Composable () -> Unit)? = null
) {
    Column(
        modifier =
            modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.screenBlock),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = Tokens.Text.tertiary.color,
            modifier = Modifier.size(EMPTY_STATE_ICON_SIZE)
        )
        Text(
            text = title,
            style = Tokens.Typography.heading.style,
            color = Tokens.Text.primary.color,
            textAlign = TextAlign.Center,
            modifier = Modifier.semantics { heading() }
        )
        Text(
            text = body,
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color,
            textAlign = TextAlign.Center
        )
        if (action != null) {
            action()
        }
    }
}
