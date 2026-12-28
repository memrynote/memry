package com.memrynote.app.design

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

private val CHIP_HORIZONTAL_PADDING = 8.dp
private val CHIP_VERTICAL_PADDING = 4.dp

@Composable
fun Chip(text: String, color: Color, modifier: Modifier = Modifier, symbol: String? = null) {
    val labelColor = Tokens.Palette.label(on = color)
    val displayText = if (symbol != null) "$symbol$text" else text
    Row(
        modifier =
            modifier
                .background(
                    color = color.copy(alpha = Tokens.Palette.chipFillAlpha),
                    shape = RoundedCornerShape(Tokens.Radius.small)
                )
                .padding(horizontal = CHIP_HORIZONTAL_PADDING, vertical = CHIP_VERTICAL_PADDING),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = displayText,
            style = Tokens.Typography.label.style,
            color = labelColor,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}
