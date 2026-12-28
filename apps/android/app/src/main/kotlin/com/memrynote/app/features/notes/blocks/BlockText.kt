package com.memrynote.app.features.notes.blocks

import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.memrynote.app.design.Tokens

private val DASH_ON = 4.dp
private val DASH_OFF = 3.dp
private val DASH_STROKE = 1.dp
private val DASH_BASELINE_OFFSET = 2.dp

@Composable
fun BlockText(
    text: AnnotatedString,
    style: TextStyle,
    align: TextAlign,
    modifier: Modifier = Modifier,
    color: Color = Tokens.Text.primary.color
) {
    val dashRanges =
        remember(text) {
            text.getStringAnnotations(
                tag = NoteInline.DASH_ANNOTATION_TAG,
                start = 0,
                end = text.length
            )
        }
    var layoutResult by remember(text) { mutableStateOf<TextLayoutResult?>(null) }
    val dashColor = Tokens.Text.secondary.color
    val resolvedStyle =
        style.copy(
            color = if (style.color != Color.Unspecified) style.color else color,
            textAlign = align
        )

    BasicText(
        text = text,
        style = resolvedStyle,
        onTextLayout = { result ->
            if (dashRanges.isNotEmpty()) {
                layoutResult = result
            }
        },
        modifier =
            modifier.drawBehind {
                val layout = layoutResult ?: return@drawBehind
                if (dashRanges.isNotEmpty() && text.isNotEmpty()) {
                    drawDashUnderlines(layout, dashRanges, text.length, dashColor)
                }
            }
    )
}

private fun DrawScope.drawDashUnderlines(
    layout: TextLayoutResult,
    ranges: List<AnnotatedString.Range<String>>,
    textLength: Int,
    dashColor: Color
) {
    val effect = PathEffect.dashPathEffect(floatArrayOf(DASH_ON.toPx(), DASH_OFF.toPx()), 0f)
    val strokeWidth = DASH_STROKE.toPx()
    val offsetY = DASH_BASELINE_OFFSET.toPx()
    for (range in ranges) {
        if (range.start >= range.end) continue
        val startOffset = range.start.coerceIn(0, textLength)
        val endOffset = (range.end - 1).coerceIn(startOffset, (textLength - 1).coerceAtLeast(0))
        val firstLine = layout.getLineForOffset(startOffset)
        val lastLine = layout.getLineForOffset(endOffset)
        for (line in firstLine..lastLine) {
            val segStart = if (line == firstLine) startOffset else layout.getLineStart(line)
            val segEnd =
                if (line == lastLine) {
                    range.end.coerceAtMost(textLength)
                } else {
                    layout.getLineEnd(line, visibleEnd = true)
                }
            if (segEnd > segStart) {
                val startBox = layout.getBoundingBox(segStart)
                val endBox = layout.getBoundingBox((segEnd - 1).coerceAtLeast(segStart))
                val y = (layout.getLineBaseline(line) + offsetY).coerceAtMost(size.height)
                drawLine(
                    color = dashColor,
                    start = Offset(minOf(startBox.left, endBox.left), y),
                    end = Offset(maxOf(startBox.right, endBox.right), y),
                    strokeWidth = strokeWidth,
                    pathEffect = effect
                )
            }
        }
    }
}
