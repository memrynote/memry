package com.memrynote.app.features.tasks.list

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens

private val ACTION_ICON_SIZE = 20.dp

@Composable
internal fun SheetBackRow(onClick: () -> Unit) {
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .heightIn(min = Tokens.Size.minimumHitArea)
                .clickable(role = Role.Button, onClick = onClick),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            imageVector = MemryIcons.back,
            contentDescription = stringResource(R.string.design_back),
            tint = Tokens.Text.secondary.color
        )
        Text(
            text = stringResource(R.string.design_back),
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color
        )
    }
    HorizontalDivider(color = Tokens.Line.border.color)
}

@Suppress("LongParameterList")
@Composable
internal fun SheetActionRow(
    label: String,
    icon: ImageVector? = null,
    leading: (@Composable () -> Unit)? = null,
    selected: Boolean = false,
    destructive: Boolean = false,
    opensSubpage: Boolean = false,
    onClick: () -> Unit
) {
    val tint: Color = if (destructive) Tokens.Interaction.destructive.color else Tokens.Text.primary.color
    val iconTint: Color = if (destructive) Tokens.Interaction.destructive.color else Tokens.Text.secondary.color
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .heightIn(min = Tokens.Size.minimumHitArea)
                .clickable(role = Role.Button, onClick = onClick),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.medium),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (leading != null) {
            leading()
        } else if (icon != null) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = iconTint,
                modifier = Modifier.size(ACTION_ICON_SIZE)
            )
        }
        Text(
            text = label,
            style = Tokens.Typography.body.style,
            color = tint,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f)
        )
        if (selected) {
            Icon(MemryIcons.check, contentDescription = null, tint = Tokens.Text.primary.color)
        } else if (opensSubpage) {
            Icon(MemryIcons.chevronForward, contentDescription = null, tint = Tokens.Text.tertiary.color)
        }
    }
}
