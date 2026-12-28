package com.memrynote.app.design

import android.content.Context
import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight

val LocalMemryDark = staticCompositionLocalOf { false }

val LocalAccentPalette =
    staticCompositionLocalOf { AccentColor.palette(AccentColor.DEFAULT_HEX) }

private const val INK_DARK_ON_PRIMARY = 0x1A_1A_1AL
private const val INK_LIGHT_ON_PRIMARY = 0xFF_FF_FFL

fun memryColorScheme(dark: Boolean, accent: AccentColor.Palette): ColorScheme {
    val inkRgb = if (dark) accent.ink.dark else accent.ink.light
    val onPrimaryRgb =
        if (AdaptiveColor.contrast(inkRgb, INK_DARK_ON_PRIMARY) >=
            AdaptiveColor.contrast(inkRgb, INK_LIGHT_ON_PRIMARY)
        ) {
            INK_DARK_ON_PRIMARY
        } else {
            INK_LIGHT_ON_PRIMARY
        }
    val background = Tokens.Canvas.background.resolve(dark)
    val surfaceVariant = Tokens.Canvas.surface.resolve(dark)
    val surfaceActive = Tokens.Canvas.surfaceActive.resolve(dark)
    val textPrimary = Tokens.Text.primary.resolve(dark)
    val actionForeground = Tokens.Interaction.actionForeground.resolve(dark)
    val destructive = Tokens.Interaction.destructive.resolve(dark)
    val errorContainer = (Tokens.Content.fill("red") ?: Tokens.Canvas.surface).resolve(dark)
    val base = if (dark) darkColorScheme() else lightColorScheme()

    return base.copy(
        primary = accent.ink.resolve(dark),
        onPrimary = AdaptiveColor.colorFromRgb(onPrimaryRgb),
        primaryContainer = accent.fill.resolve(dark),
        onPrimaryContainer = accent.foreground.resolve(dark),
        inversePrimary = accent.ink.resolve(dark = true),
        secondary = Tokens.Text.secondary.resolve(dark),
        onSecondary = actionForeground,
        secondaryContainer = surfaceActive,
        onSecondaryContainer = textPrimary,
        tertiary = Tokens.Text.tertiary.resolve(dark),
        onTertiary = actionForeground,
        tertiaryContainer = surfaceActive,
        onTertiaryContainer = textPrimary,
        background = background,
        onBackground = textPrimary,
        surface = background,
        onSurface = textPrimary,
        surfaceVariant = surfaceVariant,
        onSurfaceVariant = Tokens.Text.secondary.resolve(dark),
        surfaceTint = Color.Transparent,
        inverseSurface = Tokens.Canvas.surfaceActive.resolve(dark = true),
        inverseOnSurface = Tokens.Text.primary.resolve(dark = true),
        error = destructive,
        onError = actionForeground,
        errorContainer = errorContainer,
        onErrorContainer = destructive,
        outline = Tokens.Line.focus.resolve(dark),
        outlineVariant = Tokens.Line.border.resolve(dark),
        scrim = Color.Black,
        surfaceBright = background,
        surfaceDim = background,
        surfaceContainerLowest = background,
        surfaceContainerLow = background,
        surfaceContainer = surfaceVariant,
        surfaceContainerHigh = surfaceVariant,
        surfaceContainerHighest = surfaceActive
    )
}

val MemryTypography: Typography =
    Typography(
        displayLarge = Tokens.Typography.screenTitle.style,
        displayMedium = Tokens.Typography.screenTitle.style,
        displaySmall = Tokens.Typography.screenTitle.style,
        headlineLarge = Tokens.Typography.screenTitle.style,
        headlineMedium = Tokens.Typography.bodyHeadings[0].style,
        headlineSmall = Tokens.Typography.sectionTitle.style,
        titleLarge = Tokens.Typography.sectionTitle.style,
        titleMedium = Tokens.Typography.heading.style,
        titleSmall = Tokens.Typography.label.style,
        bodyLarge = Tokens.Typography.body.style,
        bodyMedium = Tokens.Typography.supporting.style,
        bodySmall = Tokens.Typography.caption.style,
        labelLarge = TypeRole(TypeRole.Ramp.SUPPORTING, weight = FontWeight.Medium).style,
        labelMedium = TypeRole(TypeRole.Ramp.CAPTION, weight = FontWeight.Medium).style,
        labelSmall = TypeRole(TypeRole.Ramp.MICRO, weight = FontWeight.Medium).style
    )

val MemryShapes: Shapes =
    Shapes(
        extraSmall = RoundedCornerShape(Tokens.Radius.small),
        small = RoundedCornerShape(Tokens.Radius.control),
        medium = RoundedCornerShape(Tokens.Radius.card),
        large = RoundedCornerShape(Tokens.Radius.panel),
        extraLarge = RoundedCornerShape(Tokens.Radius.container)
    )

@Composable
fun MemryTheme(appearance: Appearance = Appearance(), content: @Composable () -> Unit) {
    val systemDark = isSystemInDarkTheme()
    val dark =
        when (appearance.theme) {
            ThemeChoice.SYSTEM -> systemDark
            ThemeChoice.LIGHT, ThemeChoice.WHITE -> false
            ThemeChoice.DARK -> true
        }
    val palette = remember(appearance.accentHex) { AccentColor.palette(appearance.accentHex) }
    val colorScheme = remember(dark, palette) { memryColorScheme(dark = dark, accent = palette) }
    val reduceMotion = LocalReduceMotion.current ?: observeReduceMotion()

    val context = LocalContext.current
    SideEffect {
        context.findComponentActivity()?.applySystemBarContrast(dark)
    }

    CompositionLocalProvider(
        LocalMemryDark provides dark,
        LocalAccentPalette provides palette,
        LocalReduceMotion provides reduceMotion
    ) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = MemryTypography,
            shapes = MemryShapes,
            content = content
        )
    }
}

private tailrec fun Context.findComponentActivity(): ComponentActivity? = when (this) {
    is ComponentActivity -> this
    is ContextWrapper -> baseContext.findComponentActivity()
    else -> null
}

private fun ComponentActivity.applySystemBarContrast(dark: Boolean) {
    val style =
        if (dark) {
            SystemBarStyle.dark(android.graphics.Color.TRANSPARENT)
        } else {
            SystemBarStyle.light(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT)
        }
    enableEdgeToEdge(statusBarStyle = style, navigationBarStyle = style)
}
