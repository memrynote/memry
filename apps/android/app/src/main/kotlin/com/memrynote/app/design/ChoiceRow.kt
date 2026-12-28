package com.memrynote.app.design

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics

private const val TINTED_TILE_ALPHA = 0.10f

@Suppress("LongParameterList")
@Composable
fun ChoiceRow(
    icon: ImageVector,
    title: String,
    detail: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    tinted: Boolean = false
) {
    OutlinedCard(
        onClick = onClick,
        modifier =
            modifier
                .fillMaxWidth()
                .semantics(mergeDescendants = true) { role = Role.Button },
        shape = RoundedCornerShape(Tokens.Radius.panel),
        border = BorderStroke(Tokens.Size.hairline, Tokens.Line.border.color),
        colors =
            CardDefaults.outlinedCardColors(
                containerColor = Tokens.Canvas.background.color,
                contentColor = Tokens.Text.primary.color
            )
    ) {
        ChoiceRowContent(icon = icon, title = title, detail = detail, tinted = tinted)
    }
}

@Composable
private fun ChoiceRowContent(icon: ImageVector, title: String, detail: String, tinted: Boolean) {
    val tileFill =
        if (tinted) Tokens.Tint.base.color.copy(alpha = TINTED_TILE_ALPHA) else Tokens.Canvas.surface.color
    val iconTint = if (tinted) Tokens.Tint.base.color else Tokens.Text.primary.color

    Row(
        modifier = Modifier.fillMaxWidth().padding(Tokens.Space.inset),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.inset),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            modifier =
                Modifier
                    .size(Tokens.Size.minimumHitArea)
                    .background(tileFill, shape = RoundedCornerShape(Tokens.Radius.card)),
            contentAlignment = Alignment.Center
        ) {
            Icon(imageVector = icon, contentDescription = null, tint = iconTint)
        }
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
        ) {
            Text(
                text = title,
                style = Tokens.Typography.heading.style,
                color = Tokens.Text.primary.color
            )
            Text(
                text = detail,
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.secondary.color
            )
        }
        Icon(
            imageVector = MemryIcons.chevronForward,
            contentDescription = null,
            tint = Tokens.Text.secondary.color
        )
    }
}
