package com.memrynote.app.design

import androidx.compose.animation.core.EaseIn
import androidx.compose.animation.core.EaseInOut
import androidx.compose.animation.core.EaseOut
import androidx.compose.animation.core.Easing
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

object Tokens {
    object Canvas {
        val background = AdaptiveColor(light = 0xFF_FF_FFL, dark = 0x12_12_12L)
        val surface = AdaptiveColor(light = 0xF7_F6_F3L, dark = 0x20_20_20L)
        val surfaceActive = AdaptiveColor(light = 0xEF_EE_EAL, dark = 0x2A_2A_2AL)
    }

    object Text {
        val primary = AdaptiveColor(light = 0x37_35_2FL, dark = 0xBC_BA_B6L)
        val secondary = AdaptiveColor(light = 0x62_5F_59L, dark = 0xA5_A2_9DL)
        val tertiary = AdaptiveColor(light = 0x6F_6C_66L, dark = 0x96_93_8DL)

        val tint: AdaptiveColor
            @Composable
            @ReadOnlyComposable
            get() = LocalAccentPalette.current.ink
    }

    object Line {
        val border = AdaptiveColor(light = 0xE5_E3_DEL, dark = 0x2E_2E_2EL)
        val focus = AdaptiveColor(light = 0x6F_6C_66L, dark = 0x96_93_8DL)
        val selected = focus
    }

    object Interaction {
        val destructive = AdaptiveColor(light = 0xA3_23_1CL, dark = 0xFF_80_78L)
        val actionFill = AdaptiveColor(light = 0x37_35_2FL, dark = 0xBC_BA_B6L)
        val actionForeground = AdaptiveColor(light = 0xFF_FF_FFL, dark = 0x12_12_12L)
    }

    object Tint {
        val base: AdaptiveColor
            @Composable
            @ReadOnlyComposable
            get() = LocalAccentPalette.current.fill

        val foreground: AdaptiveColor
            @Composable
            @ReadOnlyComposable
            get() = LocalAccentPalette.current.foreground
    }

    object Space {
        val tight: Dp = 4.dp
        val small: Dp = 8.dp
        val medium: Dp = 12.dp
        val inset: Dp = 16.dp
        val section: Dp = 24.dp
        val screenInline: Dp = 24.dp
        val screenBlock: Dp = 32.dp
    }

    object Radius {
        val small: Dp = 6.dp
        val control: Dp = 8.dp
        val card: Dp = 12.dp
        val panel: Dp = 16.dp
        val container: Dp = 20.dp
    }

    object Size {
        val minimumHitArea: Dp = 48.dp
        val actionHeight: Dp = 52.dp
        val hairline: Dp = 1.dp
        val pill: Dp = 32.dp
        val coverHeight: Dp = 160.dp
        val reading: Dp = 720.dp
        val form: Dp = 560.dp
    }

    private const val MOTION_INSTANT_MS = 100
    private const val MOTION_FAST_MS = 150
    private const val MOTION_NORMAL_MS = 200
    private const val MOTION_SLOW_MS = 300
    private const val MOTION_DELIBERATE_MS = 400

    enum class Motion(val millis: Int) {
        INSTANT(MOTION_INSTANT_MS),
        FAST(MOTION_FAST_MS),
        NORMAL(MOTION_NORMAL_MS),
        SLOW(MOTION_SLOW_MS),
        DELIBERATE(MOTION_DELIBERATE_MS)
    }

    enum class Curve(val easing: Easing) {
        ENTERING(EaseOut),
        LEAVING(EaseIn),
        MOVING(EaseInOut)
    }

    fun <T> animationSpec(
        motion: Motion,
        curve: Curve = Curve.ENTERING,
        reduceMotion: Boolean
    ): FiniteAnimationSpec<T> = if (reduceMotion) {
        snap()
    } else {
        tween(durationMillis = motion.millis, easing = curve.easing)
    }

    object Typography {
        val screenTitle = TypeRole(TypeRole.Ramp.SCREEN_TITLE, weight = FontWeight.SemiBold)
        val sectionTitle = TypeRole(TypeRole.Ramp.SECTION_TITLE, weight = FontWeight.SemiBold)
        val heading = TypeRole(TypeRole.Ramp.HEADING, weight = FontWeight.SemiBold)
        val body = TypeRole(TypeRole.Ramp.BODY)
        val supporting = TypeRole(TypeRole.Ramp.SUPPORTING)
        val label = TypeRole(TypeRole.Ramp.LABEL, weight = FontWeight.Medium)
        val caption = TypeRole(TypeRole.Ramp.CAPTION)
        val editorial = TypeRole(TypeRole.Ramp.SECTION_TITLE, family = FontFamily.Serif)
        val welcomeHeadline = TypeRole(TypeRole.Ramp.SCREEN_TITLE, family = FontFamily.Serif)
        val recoveryMaterial = TypeRole(TypeRole.Ramp.BODY, family = FontFamily.Monospace)
        val technicalCaption = TypeRole(TypeRole.Ramp.CAPTION, family = FontFamily.Monospace)

        val bodyHeadings: List<TypeRole> =
            listOf(
                TypeRole(TypeRole.Ramp.DOCUMENT_TITLE, weight = FontWeight.SemiBold),
                TypeRole(TypeRole.Ramp.SECTION_TITLE, weight = FontWeight.SemiBold),
                TypeRole(TypeRole.Ramp.SUBSECTION_TITLE, weight = FontWeight.SemiBold),
                TypeRole(TypeRole.Ramp.HEADING, weight = FontWeight.SemiBold),
                TypeRole(TypeRole.Ramp.LABEL, weight = FontWeight.SemiBold),
                TypeRole(TypeRole.Ramp.SUPPORTING, weight = FontWeight.SemiBold)
            )

        fun bodyHeading(level: Int): TypeRole = bodyHeadings[level.coerceIn(1, bodyHeadings.size) - 1]
    }

    object Content : ContentTokens()

    object Task : TaskTokens()

    object Inbox : InboxTokens()

    object Palette : PaletteTokens()

    object Code : CodeTokens()

    object Calendar : TokensCalendar() {
        data class Hue(val rail: AdaptiveColor, val surface: AdaptiveColor, val meta: AdaptiveColor)
    }

    object Journal : TokensJournal()

    object Cover : CoverTokens()
}
