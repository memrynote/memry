package com.memrynote.app.design

import androidx.compose.ui.graphics.Color

data class CoverWashStops(val id: String, val fromRgb: Long, val toRgb: Long) {
    val fromColor: Color
        get() = AdaptiveColor.colorFromRgb(fromRgb)

    val toColor: Color
        get() = AdaptiveColor.colorFromRgb(toRgb)
}

open class CoverTokens internal constructor() {
    // Desktop COVER_WASHES order; NoteCoverWash.forSeed indexes into this list.
    val washes: List<CoverWashStops> =
        listOf(
            CoverWashStops("sage", 0xDF_E7_E3L, 0xB9_CC_C4L),
            CoverWashStops("sand", 0xEF_E9_DDL, 0xD6_C9_B0L),
            CoverWashStops("lilac", 0xE4_E2_EAL, 0xC2_BD_D1L),
            CoverWashStops("clay", 0xEC_E3_E1L, 0xD2_B8_B2L),
            CoverWashStops("ash", 0xE8_E6_DFL, 0xBF_BC_B2L),
            CoverWashStops("fog", 0xD9_E0_E6L, 0x9F_B0_BDL),
            CoverWashStops("wheat", 0xF0_EC_E2L, 0xC9_B9_8FL),
            CoverWashStops("moss", 0xDB_E3_DAL, 0xA3_B5_9CL),
            CoverWashStops("slate", 0x2F_34_36L, 0x5B_64_67L),
            CoverWashStops("bark", 0xE9_E4_DEL, 0xA8_9B_8CL),
            CoverWashStops("mist", 0xE6_E9_EAL, 0xB4_C2_C4L),
            CoverWashStops("plum", 0xDC_D3_E0L, 0x84_76_9AL)
        )

    private val byId: Map<String, CoverWashStops> = washes.associateBy { it.id }

    fun wash(id: String): CoverWashStops? = byId[id]

    val youtubeBadgeFill: Color = AdaptiveColor.colorFromRgb(0xCC_18_1EL)
    val youtubeBadgeIcon: Color = AdaptiveColor.colorFromRgb(0xFF_FF_FFL)
}
