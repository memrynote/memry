package com.memrynote.app.features.tasks.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.Tokens

private const val LABEL_BASE_DP = 112f
private val LABEL_ICON_SIZE = 16.dp

@Composable
fun TaskPropertyRow(title: String, icon: ImageVector, modifier: Modifier = Modifier, value: @Composable () -> Unit) {
    val fontScale = LocalDensity.current.fontScale.coerceAtLeast(1f)
    val labelWidth = (LABEL_BASE_DP * fontScale.coerceAtMost(1.5f)).dp

    Row(
        modifier = modifier.fillMaxWidth().heightIn(min = Tokens.Size.minimumHitArea),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            modifier = Modifier.width(labelWidth).clearAndSetSemantics {},
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = Tokens.Text.tertiary.color,
                modifier = Modifier.size(LABEL_ICON_SIZE)
            )
            Text(
                text = title,
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.secondary.color,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
        }
        Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            value()
        }
    }
}

@Composable
fun TaskPropertyEmpty(modifier: Modifier = Modifier, text: String = stringResource(R.string.tasks_detail_empty)) {
    Box(
        modifier =
            modifier
                .heightIn(min = Tokens.Size.minimumHitArea)
                .padding(horizontal = Tokens.Space.medium),
        contentAlignment = Alignment.CenterStart
    ) {
        Text(
            text = text,
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.tertiary.color,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}
