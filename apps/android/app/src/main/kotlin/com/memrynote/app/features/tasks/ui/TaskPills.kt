package com.memrynote.app.features.tasks.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.memrynote.app.design.AdaptiveColor
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens

private val PILL_ICON_SIZE = 14.dp
private val ADD_PILL_DASH_ON = 4.dp
private val ADD_PILL_DASH_OFF = 2.dp

sealed interface TaskPillTone {
    data object Neutral : TaskPillTone

    data class Tinted(val adaptive: AdaptiveColor) : TaskPillTone

    data class Inked(val adaptive: AdaptiveColor) : TaskPillTone

    @Composable
    fun foreground(): Color = when (this) {
        Neutral -> Tokens.Text.primary.color
        is Tinted -> Tokens.Palette.label(on = adaptive.color)
        is Inked -> adaptive.color
    }

    @Composable
    fun fill(): Color = when (this) {
        Neutral, is Inked -> Tokens.Canvas.surfaceActive.color
        is Tinted -> adaptive.color.copy(alpha = Tokens.Palette.chipFillAlpha)
    }
}

@Composable
fun TaskPillLabel(
    text: String,
    modifier: Modifier = Modifier,
    tone: TaskPillTone = TaskPillTone.Neutral,
    trailingIcons: List<ImageVector> = emptyList(),
    leading: (@Composable RowScope.() -> Unit)? = null
) {
    Box(
        modifier = modifier.heightIn(min = Tokens.Size.minimumHitArea),
        contentAlignment = Alignment.CenterStart
    ) {
        Row(
            modifier =
                Modifier
                    .defaultMinSize(minHeight = Tokens.Size.pill)
                    .background(color = tone.fill(), shape = RoundedCornerShape(percent = 50))
                    .padding(horizontal = Tokens.Space.medium, vertical = Tokens.Space.tight),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (leading != null) {
                leading()
            }
            Text(
                text = text,
                style = Tokens.Typography.supporting.style,
                color = tone.foreground(),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
            for (icon in trailingIcons) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = Tokens.Text.tertiary.color,
                    modifier = Modifier.size(PILL_ICON_SIZE)
                )
            }
        }
    }
}

@Composable
fun TaskPillIcon(icon: ImageVector, modifier: Modifier = Modifier, tint: Color? = null) {
    Icon(
        imageVector = icon,
        contentDescription = null,
        tint = tint ?: Tokens.Text.secondary.color,
        modifier = modifier.size(PILL_ICON_SIZE)
    )
}

@Composable
fun TaskComposerChip(
    text: String?,
    modifier: Modifier = Modifier,
    tone: TaskPillTone = TaskPillTone.Neutral,
    leading: @Composable RowScope.() -> Unit
) {
    val fg = if (tone == TaskPillTone.Neutral) Tokens.Text.secondary.color else tone.foreground()
    Box(
        modifier = modifier.heightIn(min = Tokens.Size.minimumHitArea),
        contentAlignment = Alignment.Center
    ) {
        Row(
            modifier =
                Modifier
                    .defaultMinSize(minWidth = Tokens.Size.pill, minHeight = Tokens.Size.pill)
                    .background(color = tone.fill(), shape = RoundedCornerShape(percent = 50))
                    .padding(horizontal = if (text == null) Tokens.Space.small else Tokens.Space.medium),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
            verticalAlignment = Alignment.CenterVertically
        ) {
            leading()
            if (text != null) {
                Text(
                    text = text,
                    style = Tokens.Typography.supporting.style.copy(fontWeight = FontWeight.Medium),
                    color = fg,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}

@Composable
fun TaskAddPill(modifier: Modifier = Modifier) {
    val borderColor = Tokens.Line.focus.color
    Box(
        modifier =
            modifier
                .defaultMinSize(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea),
        contentAlignment = Alignment.Center
    ) {
        Box(
            modifier = Modifier.size(Tokens.Size.pill).background(Color.Transparent, CircleShape),
            contentAlignment = Alignment.Center
        ) {
            Canvas(modifier = Modifier.size(Tokens.Size.pill)) {
                val strokeWidth = Tokens.Size.hairline.toPx()
                drawCircle(
                    color = borderColor,
                    radius = (size.minDimension - strokeWidth) / 2f,
                    style =
                        Stroke(
                            width = strokeWidth,
                            pathEffect =
                                PathEffect.dashPathEffect(
                                    floatArrayOf(ADD_PILL_DASH_ON.toPx(), ADD_PILL_DASH_OFF.toPx()),
                                    0f
                                )
                        )
                )
            }
            Icon(
                imageVector = MemryIcons.add,
                contentDescription = null,
                tint = Tokens.Text.tertiary.color,
                modifier = Modifier.size(PILL_ICON_SIZE)
            )
        }
    }
}
