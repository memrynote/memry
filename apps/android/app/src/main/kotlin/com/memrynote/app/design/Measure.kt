package com.memrynote.app.design

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.layout.layout
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

val LocalFullWidthReading = compositionLocalOf { false }

val LocalPaneBreakout = compositionLocalOf { true }

val LocalPaneWidth = compositionLocalOf { Dp.Unspecified }

@Composable
fun ReadingPane(modifier: Modifier = Modifier, content: @Composable BoxScope.() -> Unit) {
    BoxWithConstraints(modifier = modifier.fillMaxWidth()) {
        CompositionLocalProvider(LocalPaneWidth provides maxWidth) {
            Box(modifier = Modifier.fillMaxWidth(), content = content)
        }
    }
}

fun Modifier.measuredColumn(max: Dp): Modifier = fillMaxWidth()
    .wrapContentWidth(align = Alignment.CenterHorizontally)
    .widthIn(max = max)
    .fillMaxWidth()

fun Modifier.readingColumn(): Modifier = composed {
    if (LocalFullWidthReading.current) {
        fillMaxWidth()
    } else {
        measuredColumn(Tokens.Size.reading)
    }
}

fun Modifier.settingsPage(): Modifier = measuredColumn(Tokens.Size.reading)

fun Modifier.paneBreakout(): Modifier = composed {
    val breaksOut = LocalPaneBreakout.current
    val paneWidth = LocalPaneWidth.current
    if (!breaksOut || paneWidth == Dp.Unspecified) {
        this
    } else {
        val breakoutDp = (paneWidth - Tokens.Space.screenInline * 2).coerceAtLeast(0.dp)
        layout { measurable, constraints ->
            val columnWidth =
                if (constraints.hasBoundedWidth) {
                    constraints.maxWidth
                } else {
                    breakoutDp.roundToPx()
                }
            val targetWidth = breakoutDp.roundToPx().coerceAtLeast(columnWidth)
            val placeable =
                measurable.measure(
                    constraints.copy(minWidth = targetWidth, maxWidth = targetWidth)
                )
            layout(columnWidth, placeable.height) {
                val offsetX = (columnWidth - placeable.width) / 2
                placeable.placeRelative(x = offsetX, y = 0)
            }
        }
    }
}
