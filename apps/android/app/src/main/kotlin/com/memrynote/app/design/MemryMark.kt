@file:Suppress("MatchingDeclarationName")

package com.memrynote.app.design

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.height
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.sp
import com.memrynote.app.R

object MemryMarkShape : Shape {
    const val SOURCE_WIDTH = 680f
    const val SOURCE_HEIGHT = 547f
    const val ASPECT_RATIO = SOURCE_WIDTH / SOURCE_HEIGHT

    private const val BAR_TOP = 345f
    private const val BAR_RADIUS = 28f
    private const val LOBE_RADIUS = 169f
    private const val LOBE_CENTER_Y = 168.5f
    private const val LEFT_LOBE_X = 170f
    private const val RIGHT_LOBE_X = 510f
    private const val NOTCH_X = 340f
    private const val NOTCH_Y = 341f
    private const val LOBE_START_DEGREES = 180f
    private const val LOBE_SWEEP_DEGREES = 180f

    internal data class Geometry(
        val bar: Rect,
        val barRadius: Float,
        val leftArc: Rect,
        val rightArc: Rect,
        val notchX: Float,
        val notchY: Float
    ) {
        val bounds: Rect
            get() =
                Rect(
                    left = minOf(bar.left, leftArc.left),
                    top = minOf(bar.top, leftArc.top, rightArc.top),
                    right = maxOf(bar.right, rightArc.right),
                    bottom = maxOf(bar.bottom, notchY)
                )
    }

    internal fun geometry(size: Size): Geometry {
        val scale = minOf(size.width / SOURCE_WIDTH, size.height / SOURCE_HEIGHT)
        val originX = (size.width - SOURCE_WIDTH * scale) / 2f
        val originY = (size.height - SOURCE_HEIGHT * scale) / 2f

        fun px(x: Float): Float = originX + x * scale
        fun py(y: Float): Float = originY + y * scale

        return Geometry(
            bar =
                Rect(
                    left = px(0f),
                    top = py(BAR_TOP),
                    right = px(SOURCE_WIDTH),
                    bottom = py(SOURCE_HEIGHT)
                ),
            barRadius = BAR_RADIUS * scale,
            leftArc =
                Rect(
                    left = px(LEFT_LOBE_X - LOBE_RADIUS),
                    top = py(LOBE_CENTER_Y - LOBE_RADIUS),
                    right = px(LEFT_LOBE_X + LOBE_RADIUS),
                    bottom = py(LOBE_CENTER_Y + LOBE_RADIUS)
                ),
            rightArc =
                Rect(
                    left = px(RIGHT_LOBE_X - LOBE_RADIUS),
                    top = py(LOBE_CENTER_Y - LOBE_RADIUS),
                    right = px(RIGHT_LOBE_X + LOBE_RADIUS),
                    bottom = py(LOBE_CENTER_Y + LOBE_RADIUS)
                ),
            notchX = px(NOTCH_X),
            notchY = py(NOTCH_Y)
        )
    }

    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val geom = geometry(size)
        val path =
            Path().apply {
                addRoundRect(
                    RoundRect(
                        left = geom.bar.left,
                        top = geom.bar.top,
                        right = geom.bar.right,
                        bottom = geom.bar.bottom,
                        cornerRadius = CornerRadius(geom.barRadius, geom.barRadius)
                    )
                )
                moveTo(geom.leftArc.left, geom.leftArc.center.y)
                arcTo(
                    rect = geom.leftArc,
                    startAngleDegrees = LOBE_START_DEGREES,
                    sweepAngleDegrees = LOBE_SWEEP_DEGREES,
                    forceMoveTo = false
                )
                lineTo(geom.rightArc.left, geom.rightArc.center.y)
                arcTo(
                    rect = geom.rightArc,
                    startAngleDegrees = LOBE_START_DEGREES,
                    sweepAngleDegrees = LOBE_SWEEP_DEGREES,
                    forceMoveTo = false
                )
                lineTo(geom.notchX, geom.notchY)
                close()
            }
        return Outline.Generic(path)
    }
}

@Composable
fun MemryMark(modifier: Modifier = Modifier, tint: Color = Tokens.Tint.base.color) {
    Box(
        modifier =
            modifier
                .aspectRatio(MemryMarkShape.ASPECT_RATIO)
                .background(color = tint, shape = MemryMarkShape)
                .clearAndSetSemantics {}
    )
}

@Composable
fun BrandLockup(
    modifier: Modifier = Modifier,
    markHeight: TextUnit = 18.sp,
    role: TypeRole = Tokens.Typography.heading
) {
    val brandName = stringResource(R.string.design_brand_name)
    val markHeightDp = with(LocalDensity.current) { markHeight.toDp() }

    Row(
        modifier = modifier.clearAndSetSemantics { contentDescription = brandName },
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.CenterVertically
    ) {
        MemryMark(modifier = Modifier.height(markHeightDp))
        Text(
            text = brandName,
            style = role.style,
            color = Tokens.Text.primary.color
        )
    }
}
