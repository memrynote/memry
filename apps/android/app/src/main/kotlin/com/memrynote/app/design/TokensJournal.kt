package com.memrynote.app.design

import androidx.compose.ui.text.font.FontFamily

open class TokensJournal internal constructor() {
    val title = TypeRole(TypeRole.Ramp.SCREEN_TITLE, family = FontFamily.Serif)

    val activity1 = AdaptiveColor(light = 0x9B_E9_A8L, dark = 0x0E_44_29L)
    val activity2 = AdaptiveColor(light = 0x40_C4_63L, dark = 0x00_6D_32L)
    val activity3 = AdaptiveColor(light = 0x30_A1_4EL, dark = 0x26_A6_41L)
    val activity4 = AdaptiveColor(light = 0x21_6E_39L, dark = 0x39_D3_53L)
    val activityEmpty = AdaptiveColor(light = 0xC9_C6_C0L, dark = 0x4A_4A_4AL)

    val fogMorning = AdaptiveColor(light = 0xD9_77_06L, dark = 0xF5_9E_0BL)
    val fogAfternoon = AdaptiveColor(light = 0xEA_58_0CL, dark = 0xF9_73_16L)
    val fogEvening = AdaptiveColor(light = 0x63_66_F1L, dark = 0x81_8C_F8L)
    val fogNight = AdaptiveColor(light = 0x4F_46_E5L, dark = 0x63_66_F1L)

    val fogAlpha: Float = 0.22f
    val currentMonthRingAlpha: Float = 0.4f
    val futureAlpha: Float = 0.55f

    fun activity(level: Int): AdaptiveColor = when {
        level == ACTIVITY_LEVEL_1 -> activity1
        level == ACTIVITY_LEVEL_2 -> activity2
        level == ACTIVITY_LEVEL_3 -> activity3
        level >= ACTIVITY_LEVEL_4 -> activity4
        else -> activityEmpty
    }

    fun fog(hour: Int): AdaptiveColor = when (hour) {
        in MORNING_START until AFTERNOON_START -> fogMorning
        in AFTERNOON_START until EVENING_START -> fogAfternoon
        in EVENING_START until NIGHT_START -> fogEvening
        else -> fogNight
    }

    private companion object {
        const val ACTIVITY_LEVEL_1 = 1
        const val ACTIVITY_LEVEL_2 = 2
        const val ACTIVITY_LEVEL_3 = 3
        const val ACTIVITY_LEVEL_4 = 4
        const val MORNING_START = 5
        const val AFTERNOON_START = 12
        const val EVENING_START = 18
        const val NIGHT_START = 21
    }
}
