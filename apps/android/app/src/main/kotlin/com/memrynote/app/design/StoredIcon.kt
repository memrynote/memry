@file:Suppress("MatchingDeclarationName")

package com.memrynote.app.design

import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

object StoredIconValue {
    private const val CUSTOM_PREFIX = "custom:"
    private const val ASCII_MAX = 0x7F

    fun emoji(value: String?): String? {
        if (value.isNullOrEmpty()) return null
        val hasNonAscii = value.codePoints().anyMatch { it > ASCII_MAX }
        return if (hasNonAscii) value else null
    }

    fun isCustom(value: String?): Boolean = value?.startsWith(CUSTOM_PREFIX) == true
}

private val DEFAULT_ICON_SIZE = 20.dp

@Composable
fun StoredIcon(
    value: String?,
    modifier: Modifier = Modifier,
    fallback: ImageVector? = null,
    tint: Color = Tokens.Text.primary.color,
    size: Dp = DEFAULT_ICON_SIZE
) {
    when {
        StoredIconValue.isCustom(value) -> {
            Spacer(modifier = modifier.size(size).clearAndSetSemantics {})
        }

        StoredIconValue.emoji(value) != null -> {
            val glyph = StoredIconValue.emoji(value) ?: return
            Text(
                text = glyph,
                style = Tokens.Typography.body.style,
                modifier = modifier.clearAndSetSemantics {}
            )
        }

        fallback != null -> {
            Icon(
                imageVector = fallback,
                contentDescription = null,
                tint = tint,
                modifier = modifier.size(size)
            )
        }
    }
}
