package com.memrynote.app.design

import androidx.annotation.StringRes
import com.memrynote.app.R

private val ICON_SWATCH_CHECK = AdaptiveColor(light = 0x1F_1E_1CL, dark = 0xF5_F4_F0L)

/**
 * 18-swatch (3x6) theme-aware icon background palette mirroring
 * `packages/contracts/src/icon-colors.ts` (Light/Dark hex parity + >= 4.5:1 WCAG AA).
 */
enum class IconColor(val raw: String, @param:StringRes val accessibilityNameRes: Int, val tone: Tone) {
    DEFAULT(
        raw = "default",
        accessibilityNameRes = R.string.design_icon_color_default,
        tone =
            Tone(
                bg = AdaptiveColor(light = 0xEF_EF_EEL, dark = 0x2A_2A_28L),
                border = AdaptiveColor(light = 0xD8_D8_D4L, dark = 0x3E_3E_3BL),
                fg = AdaptiveColor(light = 0x52_51_4EL, dark = 0xC8_C6_C1L),
                swatchBg = AdaptiveColor(light = 0xEC_EC_EBL, dark = 0x2E_2E_2BL),
                swatchBorder = AdaptiveColor(light = 0xC7_C7_C3L, dark = 0x4D_4D_49L),
                swatchCheck = ICON_SWATCH_CHECK
            )
    ),
    CORAL(
        raw = "coral",
        accessibilityNameRes = R.string.design_icon_color_coral,
        tone =
            Tone(
                bg = AdaptiveColor(light = 0xFF_E8_E5L, dark = 0x3B_22_20L),
                border = AdaptiveColor(light = 0xF9_B7_B0L, dark = 0x66_34_30L),
                fg = AdaptiveColor(light = 0xB0_2F_27L, dark = 0xFC_A5_9DL),
                swatchBg = AdaptiveColor(light = 0xFF_E1_DDL, dark = 0x42_25_23L),
                swatchBorder = AdaptiveColor(light = 0xF4_93_88L, dark = 0x9A_48_42L),
                swatchCheck = ICON_SWATCH_CHECK
            )
    ),
    PINK(
        raw = "pink",
        accessibilityNameRes = R.string.design_icon_color_pink,
        tone =
            Tone(
                bg = AdaptiveColor(light = 0xFF_E7_F1L, dark = 0x3A_20_2BL),
                border = AdaptiveColor(light = 0xF7_B4_D0L, dark = 0x66_31_49L),
                fg = AdaptiveColor(light = 0xAD_26_60L, dark = 0xF9_A8_CBL),
                swatchBg = AdaptiveColor(light = 0xFF_DF_ECL, dark = 0x41_23_30L),
                swatchBorder = AdaptiveColor(light = 0xF2_8D_B8L, dark = 0x99_42_6AL),
                swatchCheck = ICON_SWATCH_CHECK
            )
    ),
    ORCHID(
        raw = "orchid",
        accessibilityNameRes = R.string.design_icon_color_orchid,
        tone =
            Tone(
                bg = AdaptiveColor(light = 0xF8_E8_FFL, dark = 0x34_20_3CL),
                border = AdaptiveColor(light = 0xE4_B5_FAL, dark = 0x5A_31_6BL),
                fg = AdaptiveColor(light = 0x85_28_ADL, dark = 0xE3_A8_FAL),
                swatchBg = AdaptiveColor(light = 0xF5_DF_FFL, dark = 0x3A_24_44L),
                swatchBorder = AdaptiveColor(light = 0xD8_90_F5L, dark = 0x85_45_A0L),
                swatchCheck = ICON_SWATCH_CHECK
            )
    ),
    PURPLE(
        raw = "purple",
        accessibilityNameRes = R.string.design_icon_color_purple,
        tone =
            Tone(
                bg = AdaptiveColor(light = 0xF0_E9_FFL, dark = 0x2C_21_3DL),
                border = AdaptiveColor(light = 0xD2_BC_FAL, dark = 0x4D_36_70L),
                fg = AdaptiveColor(light = 0x65_2E_B3L, dark = 0xCC_B0_FAL),
                swatchBg = AdaptiveColor(light = 0xEB_E1_FFL, dark = 0x33_26_47L),
                swatchBorder = AdaptiveColor(light = 0xBA_9A_F6L, dark = 0x74_4F_A8L),
                swatchCheck = ICON_SWATCH_CHECK
            )
    ),
    INDIGO(
        raw = "indigo",
        accessibilityNameRes = R.string.design_icon_color_indigo,
        tone =
            Tone(
                bg = AdaptiveColor(light = 0xEA_EB_FFL, dark = 0x23_24_3FL),
                border = AdaptiveColor(light = 0xBF_C2_FAL, dark = 0x3D_40_73L),
                fg = AdaptiveColor(light = 0x3E_3E_B0L, dark = 0xB2_B5_FAL),
                swatchBg = AdaptiveColor(light = 0xE3_E5_FFL, dark = 0x29_2A_48L),
                swatchBorder = AdaptiveColor(light = 0x9C_A0_F6L, dark = 0x5D_61_ADL),
                swatchCheck = ICON_SWATCH_CHECK
            )
    ),
    COBALT(
        raw = "cobalt",
        accessibilityNameRes = R.string.design_icon_color_cobalt,
        tone =
            Tone(
                bg = AdaptiveColor(light = 0xE6_EE_FFL, dark = 0x1E_28_3EL),
                border = AdaptiveColor(light = 0xB3_CB_FAL, dark = 0x34_48_73L),
                fg = AdaptiveColor(light = 0x27_4C_ADL, dark = 0xA2_C0_FAL),
                swatchBg = AdaptiveColor(light = 0xDE_E8_FFL, dark = 0x23_2E_47L),
                swatchBorder = AdaptiveColor(light = 0x8B_B0_F5L, dark = 0x4E_6C_ADL),
                swatchCheck = ICON_SWATCH_CHECK
            )
    ),
    BLUE(
        raw = "blue",
        accessibilityNameRes = R.string.design_icon_color_blue,
        tone =
            Tone(
                bg = AdaptiveColor(light = 0xE3_F1_FFL, dark = 0x1C_2B_3CL),
                border = AdaptiveColor(light = 0xA8_D2_FAL, dark = 0x2E_4C_6EL),
                fg = AdaptiveColor(light = 0x1A_59_A3L, dark = 0x96_C9_FAL),
                swatchBg = AdaptiveColor(light = 0xDA_EC_FFL, dark = 0x20_31_44L),
                swatchBorder = AdaptiveColor(light = 0x7A_BA_F5L, dark = 0x44_72_A6L),
                swatchCheck = ICON_SWATCH_CHECK
            )
    ),
    SKY(
        raw = "sky",
        accessibilityNameRes = R.string.design_icon_color_sky,
        tone =
            Tone(
                bg = AdaptiveColor(light = 0xDF_F4_FFL, dark = 0x1A_2D_3AL),
                border = AdaptiveColor(light = 0x99_DB_FAL, dark = 0x2B_50_69L),
                fg = AdaptiveColor(light = 0x0E_61_8AL, dark = 0x8A_D4_FAL),
                swatchBg = AdaptiveColor(light = 0xD5_EF_FFL, dark = 0x1E_34_42L),
                swatchBorder = AdaptiveColor(light = 0x66_C6_F5L, dark = 0x3F_79_9EL),
                swatchCheck = ICON_SWATCH_CHECK
            )
    ),
    CYAN(
        raw = "cyan",
        accessibilityNameRes = R.string.design_icon_color_cyan,
        tone =
            Tone(
                bg = AdaptiveColor(light = 0xDC_F7_FAL, dark = 0x18_2F_33L),
                border = AdaptiveColor(light = 0x8E_E0_EBL, dark = 0x29_54_5CL),
                fg = AdaptiveColor(light = 0x0B_67_74L, dark = 0x7C_E0_ECL),
                swatchBg = AdaptiveColor(light = 0xD0_F3_F8L, dark = 0x1D_36_3AL),
                swatchBorder = AdaptiveColor(light = 0x56_CA_DFL, dark = 0x3C_7E_8AL),
                swatchCheck = ICON_SWATCH_CHECK
            )
    ),
    TEAL(
        raw = "teal",
        accessibilityNameRes = R.string.design_icon_color_teal,
        tone =
            Tone(
                bg = AdaptiveColor(light = 0xDC_F7_F0L, dark = 0x18_30_2BL),
                border = AdaptiveColor(light = 0x8F_E0_CCL, dark = 0x29_57_4DL),
                fg = AdaptiveColor(light = 0x0F_69_54L, dark = 0x7E_E2_CAL),
                swatchBg = AdaptiveColor(light = 0xD0_F4_EAL, dark = 0x1D_38_32L),
                swatchBorder = AdaptiveColor(light = 0x5A_CF_B3L, dark = 0x3D_82_73L),
                swatchCheck = ICON_SWATCH_CHECK
            )
    ),
    EMERALD(
        raw = "emerald",
        accessibilityNameRes = R.string.design_icon_color_emerald,
        tone =
            Tone(
                bg = AdaptiveColor(light = 0xDF_F7_E9L, dark = 0x1A_30_23L),
                border = AdaptiveColor(light = 0x96_DF_B5L, dark = 0x2D_57_3EL),
                fg = AdaptiveColor(light = 0x15_6A_3BL, dark = 0x86_E2_ADL),
                swatchBg = AdaptiveColor(light = 0xD3_F3_E1L, dark = 0x1F_38_29L),
                swatchBorder = AdaptiveColor(light = 0x61_CC_8EL, dark = 0x43_82_5DL),
                swatchCheck = ICON_SWATCH_CHECK
            )
    ),
    GREEN(
        raw = "green",
        accessibilityNameRes = R.string.design_icon_color_green,
        tone =
            Tone(
                bg = AdaptiveColor(light = 0xE6_F7_DEL, dark = 0x20_30_1BL),
                border = AdaptiveColor(light = 0xA7_DF_8FL, dark = 0x38_57_2DL),
                fg = AdaptiveColor(light = 0x28_6A_17L, dark = 0x9B_E2_82L),
                swatchBg = AdaptiveColor(light = 0xDC_F3_D2L, dark = 0x25_38_1FL),
                swatchBorder = AdaptiveColor(light = 0x7A_CB_5AL, dark = 0x53_82_44L),
                swatchCheck = ICON_SWATCH_CHECK
            )
    ),
    LIME(
        raw = "lime",
        accessibilityNameRes = R.string.design_icon_color_lime,
        tone =
            Tone(
                bg = AdaptiveColor(light = 0xEF_F7_D6L, dark = 0x29_2F_17L),
                border = AdaptiveColor(light = 0xC6_DF_77L, dark = 0x49_54_26L),
                fg = AdaptiveColor(light = 0x48_64_0CL, dark = 0xC7_E2_72L),
                swatchBg = AdaptiveColor(light = 0xE8_F3_C5L, dark = 0x30_37_1BL),
                swatchBorder = AdaptiveColor(light = 0xA6_CC_40L, dark = 0x6D_7E_38L),
                swatchCheck = ICON_SWATCH_CHECK
            )
    ),
    YELLOW(
        raw = "yellow",
        accessibilityNameRes = R.string.design_icon_color_yellow,
        tone =
            Tone(
                bg = AdaptiveColor(light = 0xFF_F6_D1L, dark = 0x33_2D_15L),
                border = AdaptiveColor(light = 0xF5_DA_6BL, dark = 0x5E_51_22L),
                fg = AdaptiveColor(light = 0x7A_59_00L, dark = 0xF5_D6_6BL),
                swatchBg = AdaptiveColor(light = 0xFF_F0_B5L, dark = 0x3C_35_19L),
                swatchBorder = AdaptiveColor(light = 0xEE_C7_34L, dark = 0x8C_78_32L),
                swatchCheck = ICON_SWATCH_CHECK
            )
    ),
    AMBER(
        raw = "amber",
        accessibilityNameRes = R.string.design_icon_color_amber,
        tone =
            Tone(
                bg = AdaptiveColor(light = 0xFF_F0_D6L, dark = 0x36_29_17L),
                border = AdaptiveColor(light = 0xF7_C9_7AL, dark = 0x63_48_24L),
                fg = AdaptiveColor(light = 0x8C_4C_06L, dark = 0xF7_C3_74L),
                swatchBg = AdaptiveColor(light = 0xFF_E7_BFL, dark = 0x3F_30_1BL),
                swatchBorder = AdaptiveColor(light = 0xF0_AD_44L, dark = 0x94_6B_35L),
                swatchCheck = ICON_SWATCH_CHECK
            )
    ),
    ORANGE(
        raw = "orange",
        accessibilityNameRes = R.string.design_icon_color_orange,
        tone =
            Tone(
                bg = AdaptiveColor(light = 0xFF_ED_E0L, dark = 0x38_25_1AL),
                border = AdaptiveColor(light = 0xF7_BC_91L, dark = 0x66_3F_29L),
                fg = AdaptiveColor(light = 0xA6_3E_12L, dark = 0xF9_B0_80L),
                swatchBg = AdaptiveColor(light = 0xFF_E2_CEL, dark = 0x41_2B_1EL),
                swatchBorder = AdaptiveColor(light = 0xF0_98_5EL, dark = 0x99_5E_3DL),
                swatchCheck = ICON_SWATCH_CHECK
            )
    ),
    RED(
        raw = "red",
        accessibilityNameRes = R.string.design_icon_color_red,
        tone =
            Tone(
                bg = AdaptiveColor(light = 0xFF_E5_E7L, dark = 0x39_20_23L),
                border = AdaptiveColor(light = 0xF7_A9_B0L, dark = 0x66_31_38L),
                fg = AdaptiveColor(light = 0xB0_24_34L, dark = 0xFA_9F_A8L),
                swatchBg = AdaptiveColor(light = 0xFF_DA_DFL, dark = 0x42_24_28L),
                swatchBorder = AdaptiveColor(light = 0xF0_81_8CL, dark = 0x99_47_52L),
                swatchCheck = ICON_SWATCH_CHECK
            )
    );

    data class Tone(
        val bg: AdaptiveColor,
        val border: AdaptiveColor,
        val fg: AdaptiveColor,
        val swatchBg: AdaptiveColor,
        val swatchBorder: AdaptiveColor,
        val swatchCheck: AdaptiveColor
    )

    val storedValue: String?
        get() = if (this == DEFAULT) null else raw

    companion object {
        private val byRaw: Map<String, IconColor> = entries.associateBy { it.raw }

        val rows: List<List<IconColor>> =
            listOf(
                listOf(DEFAULT, CORAL, PINK, ORCHID, PURPLE, INDIGO),
                listOf(COBALT, BLUE, SKY, CYAN, TEAL, EMERALD),
                listOf(GREEN, LIME, YELLOW, AMBER, ORANGE, RED)
            )

        fun normalize(raw: String?): IconColor? {
            if (raw.isNullOrEmpty() || raw == DEFAULT.raw) return null
            return byRaw[raw]
        }

        fun resolve(raw: String?): IconColor = normalize(raw) ?: DEFAULT
    }
}
