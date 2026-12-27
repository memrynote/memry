package com.memrynote.app.design

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import com.memrynote.app.R

enum class MemryButtonKind {
    PRIMARY,
    SECONDARY,
    DESTRUCTIVE
}

@Composable
fun MemryButton(
    kind: MemryButtonKind,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    content: @Composable RowScope.() -> Unit
) {
    val buttonModifier = modifier.fillMaxWidth().heightIn(min = Tokens.Size.actionHeight)
    when (kind) {
        MemryButtonKind.PRIMARY ->
            MemryFilledButton(
                containerColor = Tokens.Interaction.actionFill.color,
                onClick = onClick,
                modifier = buttonModifier,
                enabled = enabled,
                content = content
            )

        MemryButtonKind.DESTRUCTIVE ->
            MemryFilledButton(
                containerColor = Tokens.Interaction.destructive.color,
                onClick = onClick,
                modifier = buttonModifier,
                enabled = enabled,
                content = content
            )

        MemryButtonKind.SECONDARY ->
            MemrySecondaryButton(
                onClick = onClick,
                modifier = buttonModifier,
                enabled = enabled,
                content = content
            )
    }
}

@Composable
private fun MemryFilledButton(
    containerColor: Color,
    onClick: () -> Unit,
    modifier: Modifier,
    enabled: Boolean,
    content: @Composable RowScope.() -> Unit
) {
    Button(
        onClick = onClick,
        modifier = modifier,
        enabled = enabled,
        shape = RoundedCornerShape(Tokens.Radius.card),
        contentPadding = PaddingValues(horizontal = Tokens.Space.inset, vertical = Tokens.Space.medium),
        colors =
            ButtonDefaults.buttonColors(
                containerColor = containerColor,
                contentColor = Tokens.Interaction.actionForeground.color,
                disabledContainerColor = Tokens.Canvas.surfaceActive.color,
                disabledContentColor = Tokens.Text.secondary.color
            )
    ) {
        ProvideTextStyle(Tokens.Typography.heading.style) { content() }
    }
}

@Composable
private fun MemrySecondaryButton(
    onClick: () -> Unit,
    modifier: Modifier,
    enabled: Boolean,
    content: @Composable RowScope.() -> Unit
) {
    OutlinedButton(
        onClick = onClick,
        modifier = modifier,
        enabled = enabled,
        shape = RoundedCornerShape(Tokens.Radius.card),
        contentPadding = PaddingValues(horizontal = Tokens.Space.inset, vertical = Tokens.Space.medium),
        border = if (enabled) BorderStroke(Tokens.Size.hairline, Tokens.Line.border.color) else null,
        colors =
            ButtonDefaults.outlinedButtonColors(
                containerColor = Tokens.Canvas.background.color,
                contentColor = Tokens.Text.primary.color,
                disabledContainerColor = Tokens.Canvas.surfaceActive.color,
                disabledContentColor = Tokens.Text.secondary.color
            )
    ) {
        ProvideTextStyle(Tokens.Typography.heading.style) { content() }
    }
}

@Composable
fun BackNavigationIcon(onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    IconButton(
        onClick = onClick,
        enabled = enabled,
        modifier =
            modifier.sizeIn(
                minWidth = Tokens.Size.minimumHitArea,
                minHeight = Tokens.Size.minimumHitArea
            )
    ) {
        Icon(
            imageVector = MemryIcons.back,
            contentDescription = stringResource(R.string.design_back),
            tint = if (enabled) Tokens.Text.primary.color else Tokens.Text.tertiary.color
        )
    }
}

enum class Provider {
    GOOGLE
}

@Composable
fun ProviderButton(provider: Provider, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val title =
        when (provider) {
            Provider.GOOGLE -> stringResource(R.string.design_continue_with_google)
        }
    OutlinedButton(
        onClick = onClick,
        modifier = modifier.fillMaxWidth().heightIn(min = Tokens.Size.actionHeight),
        enabled = enabled,
        shape = RoundedCornerShape(Tokens.Radius.card),
        contentPadding =
            PaddingValues(horizontal = Tokens.Space.inset, vertical = Tokens.Space.medium),
        border =
            if (enabled) {
                BorderStroke(Tokens.Size.hairline, Tokens.Line.border.color)
            } else {
                null
            },
        colors =
            ButtonDefaults.outlinedButtonColors(
                containerColor = Tokens.Canvas.background.color,
                contentColor = Tokens.Text.primary.color,
                disabledContainerColor = Tokens.Canvas.surfaceActive.color,
                disabledContentColor = Tokens.Text.secondary.color
            )
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
            verticalAlignment = Alignment.CenterVertically
        ) {
            when (provider) {
                Provider.GOOGLE -> {
                    GoogleMark(
                        modifier =
                            Modifier
                                .size(GOOGLE_MARK_SIZE_DP.dp)
                                .clearAndSetSemantics {}
                    )
                }
            }
            Text(
                text = title,
                style = Tokens.Typography.heading.style
            )
        }
    }
}

@Composable
fun GoogleMark(modifier: Modifier = Modifier) {
    Canvas(modifier = modifier) {
        val unit = minOf(size.width, size.height) / GOOGLE_GRID
        val centerX = size.width / 2f
        val centerY = size.height / 2f
        val outerRadius = GOOGLE_OUTER_RADIUS * unit
        val innerRadius = GOOGLE_INNER_RADIUS * unit
        val outerRect =
            Rect(
                left = centerX - outerRadius,
                top = centerY - outerRadius,
                right = centerX + outerRadius,
                bottom = centerY + outerRadius
            )
        val innerRect =
            Rect(
                left = centerX - innerRadius,
                top = centerY - innerRadius,
                right = centerX + innerRadius,
                bottom = centerY + innerRadius
            )

        for (segment in googleSegments) {
            val path =
                Path().apply {
                    arcTo(
                        rect = outerRect,
                        startAngleDegrees = segment.startDegrees,
                        sweepAngleDegrees = segment.sweepDegrees,
                        forceMoveTo = false
                    )
                    arcTo(
                        rect = innerRect,
                        startAngleDegrees = segment.startDegrees + segment.sweepDegrees,
                        sweepAngleDegrees = -segment.sweepDegrees,
                        forceMoveTo = false
                    )
                    close()
                }
            drawPath(path = path, color = segment.color)
        }

        val originX = centerX - (GOOGLE_GRID / 2f) * unit
        val originY = centerY - (GOOGLE_GRID / 2f) * unit
        val barWidth = GOOGLE_BAR_WIDTH * unit
        val barHeight = GOOGLE_BAR_HEIGHT * unit
        drawRect(
            color = googleSegments[0].color,
            topLeft =
                Offset(
                    x = originX + GOOGLE_BAR_CENTER_X * unit - barWidth / 2f,
                    y = originY + GOOGLE_BAR_CENTER_Y * unit - barHeight / 2f
                ),
            size = Size(width = barWidth, height = barHeight)
        )
    }
}

private data class GoogleSegment(val startDegrees: Float, val sweepDegrees: Float, val color: Color)

private val googleSegments =
    listOf(
        GoogleSegment(startDegrees = 312f, sweepDegrees = 97f, color = Color(0xFF_42_85_F4L)),
        GoogleSegment(startDegrees = 49f, sweepDegrees = 104f, color = Color(0xFF_34_A8_53L)),
        GoogleSegment(startDegrees = 153f, sweepDegrees = 54f, color = Color(0xFF_FB_BC_05L)),
        GoogleSegment(startDegrees = 207f, sweepDegrees = 105f, color = Color(0xFF_EA_43_35L))
    )

private const val GOOGLE_MARK_SIZE_DP = 20
private const val GOOGLE_GRID = 24f
private const val GOOGLE_OUTER_RADIUS = 11f
private const val GOOGLE_INNER_RADIUS = 6.5f
private const val GOOGLE_BAR_WIDTH = 10.36f
private const val GOOGLE_BAR_HEIGHT = 4.26f
private const val GOOGLE_BAR_CENTER_X = 17.18f
private const val GOOGLE_BAR_CENTER_Y = 12.13f
