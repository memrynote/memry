@file:Suppress("MatchingDeclarationName")

package com.memrynote.app.design

import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt

sealed interface StoredIconKind {
    data class Emoji(val glyph: String) : StoredIconKind

    data class HugeIcon(val name: String) : StoredIconKind

    data class Custom(val id: String) : StoredIconKind

    data object None : StoredIconKind

    val accessibilityLabel: String?
        get() =
            when (this) {
                is Emoji -> glyph
                is HugeIcon -> HugeIconCatalog.displayName(name)
                is Custom, None -> null
            }

    val isRenderable: Boolean
        get() =
            when (this) {
                is Emoji, is HugeIcon, is Custom -> true
                None -> false
            }

    companion object {
        private const val CUSTOM_PREFIX = "custom:"
        private const val ICON_PREFIX = "icon:"
        private const val ASCII_MAX = 0x7F

        fun parse(value: String?, hasHugeIcon: (String) -> Boolean): StoredIconKind = when {
            value.isNullOrEmpty() -> None

            value.startsWith(CUSTOM_PREFIX) -> value.removePrefix(CUSTOM_PREFIX).takeIf {
                it.isNotEmpty()
            }?.let(::Custom)
                ?: None

            value.startsWith(ICON_PREFIX) -> value.removePrefix(ICON_PREFIX).takeIf {
                it.isNotEmpty() && hasHugeIcon(it)
            }?.let(::HugeIcon)
                ?: None

            value.any { it.code > ASCII_MAX } -> Emoji(value)

            else -> None
        }

        fun parse(value: String?, context: Context? = null): StoredIconKind =
            parse(value) { name -> HugeIconCatalog.hasIcon(name, context) }
    }
}

object StoredIconValue {
    private const val CUSTOM_PREFIX = "custom:"
    private const val ASCII_MAX = 0x7F

    fun emoji(value: String?): String? {
        if (value.isNullOrEmpty()) return null
        var index = 0
        while (index < value.length && value[index].code <= ASCII_MAX) {
            index += 1
        }
        return if (index < value.length) value else null
    }

    fun isCustom(value: String?): Boolean = value?.startsWith(CUSTOM_PREFIX) == true

    /**
     * Preserves an untouched non-emoji stored value (desktop `icon:<Name>`, `custom:<id>`,
     * legacy lucide name) byte for byte when a text-only emoji field is saved unchanged.
     */
    fun savedTextFieldIcon(stored: String?, typed: String): String? {
        if (typed == emoji(stored).orEmpty()) return stored
        return typed.takeIf { it.isNotEmpty() }?.take(MAX_TYPED_ICON_LENGTH)
    }

    private const val MAX_TYPED_ICON_LENGTH = 8
}

private val DEFAULT_ICON_SIZE = 20.dp
private val DEFAULT_BADGE_SIZE = 22.dp
private val MIN_BADGE_CORNER_RADIUS = 5.dp
private const val BADGE_CORNER_FACTOR = 0.28f
private const val BADGE_EMOJI_FACTOR = 0.58f
private const val BADGE_HUGEICON_FACTOR = 0.65f
private const val MIN_BORDER_DP = 0.75f

@Suppress("LongParameterList")
@Composable
fun StoredIcon(
    value: String?,
    modifier: Modifier = Modifier,
    fallback: ImageVector? = null,
    tint: Color = Tokens.Text.primary.color,
    size: Dp = DEFAULT_ICON_SIZE,
    badge: Boolean = false,
    iconColor: String? = null,
    badgeSize: Dp = DEFAULT_BADGE_SIZE,
    cornerRadius: Dp? = null
) {
    val context = LocalContext.current
    val kind = StoredIconKind.parse(value, context)
    if (badge) {
        StoredIconBadge(
            kind = kind,
            fallback = fallback,
            tint = tint,
            iconColor = iconColor,
            badgeSize = badgeSize,
            cornerRadius = cornerRadius,
            fallbackSize = size,
            modifier = modifier
        )
    } else {
        StoredIconPlain(
            kind = kind,
            fallback = fallback,
            tint = tint,
            size = size,
            modifier = modifier
        )
    }
}

@Composable
private fun StoredIconPlain(kind: StoredIconKind, fallback: ImageVector?, tint: Color, size: Dp, modifier: Modifier) {
    when (kind) {
        is StoredIconKind.Emoji -> {
            Text(
                text = kind.glyph,
                style = Tokens.Typography.body.style,
                modifier = modifier.clearAndSetSemantics {}
            )
        }

        is StoredIconKind.HugeIcon -> {
            HugeIconView(
                name = kind.name,
                tint = tint,
                modifier = modifier.size(size).clearAndSetSemantics {}
            )
        }

        is StoredIconKind.Custom -> {
            Spacer(modifier = modifier.size(size).clearAndSetSemantics {})
        }

        StoredIconKind.None -> {
            if (fallback != null) {
                Icon(
                    imageVector = fallback,
                    contentDescription = null,
                    tint = tint,
                    modifier = modifier.size(size)
                )
            }
        }
    }
}

@Suppress("LongParameterList")
@Composable
private fun StoredIconBadge(
    kind: StoredIconKind,
    fallback: ImageVector?,
    tint: Color,
    iconColor: String?,
    badgeSize: Dp,
    cornerRadius: Dp?,
    fallbackSize: Dp,
    modifier: Modifier
) {
    val density = LocalDensity.current
    val tone = IconColor.resolve(iconColor).tone
    val radius = cornerRadius ?: maxOf(MIN_BADGE_CORNER_RADIUS, (badgeSize.value * BADGE_CORNER_FACTOR).roundToInt().dp)
    val shape = RoundedCornerShape(radius)
    val borderWidth = maxOf(with(density) { 1f.toDp() }, MIN_BORDER_DP.dp)

    when (kind) {
        is StoredIconKind.Emoji -> {
            val emojiFontSize = with(density) { (badgeSize * BADGE_EMOJI_FACTOR).toSp() }
            StoredIconBadgeBox(
                tone = tone,
                badgeSize = badgeSize,
                shape = shape,
                borderWidth = borderWidth,
                modifier = modifier
            ) {
                Text(
                    text = kind.glyph,
                    style = Tokens.Typography.body.style.copy(fontSize = emojiFontSize, lineHeight = emojiFontSize),
                    textAlign = TextAlign.Center,
                    maxLines = 1,
                    softWrap = false
                )
            }
        }

        is StoredIconKind.HugeIcon -> {
            val glyphSide = (badgeSize.value * BADGE_HUGEICON_FACTOR).roundToInt().dp
            StoredIconBadgeBox(
                tone = tone,
                badgeSize = badgeSize,
                shape = shape,
                borderWidth = borderWidth,
                modifier = modifier
            ) {
                HugeIconView(name = kind.name, tint = tone.fg.color, modifier = Modifier.size(glyphSide))
            }
        }

        is StoredIconKind.Custom -> {
            StoredIconBadgeBox(
                tone = tone,
                badgeSize = badgeSize,
                shape = shape,
                borderWidth = borderWidth,
                modifier = modifier
            ) {
            }
        }

        StoredIconKind.None -> {
            if (fallback != null) {
                Icon(
                    imageVector = fallback,
                    contentDescription = null,
                    tint = tint,
                    modifier = modifier.size(fallbackSize)
                )
            }
        }
    }
}

@Suppress("LongParameterList")
@Composable
private fun StoredIconBadgeBox(
    tone: IconColor.Tone,
    badgeSize: Dp,
    shape: RoundedCornerShape,
    borderWidth: Dp,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit
) {
    Box(
        modifier =
            modifier
                .size(badgeSize)
                .background(tone.bg.color, shape)
                .border(borderWidth, tone.border.color, shape)
                .clearAndSetSemantics {},
        contentAlignment = Alignment.Center
    ) {
        content()
    }
}
