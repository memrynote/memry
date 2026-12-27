package com.memrynote.app.design

import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.sp

data class TypeRole(
    val ramp: Ramp,
    val family: FontFamily = FontFamily.Default,
    val weight: FontWeight = FontWeight.Normal
) {
    enum class Ramp(val size: TextUnit, val lineHeight: TextUnit) {
        SCREEN_TITLE(32.sp, 40.sp),
        DOCUMENT_TITLE(28.sp, 36.sp),
        SECTION_TITLE(22.sp, 28.sp),
        SUBSECTION_TITLE(20.sp, 26.sp),
        HEADING(18.sp, 24.sp),
        BODY(16.sp, 24.sp),
        LABEL(15.sp, 22.sp),
        SUPPORTING(14.sp, 20.sp),
        CAPTION(12.sp, 16.sp),
        MICRO(11.sp, 16.sp)
    }

    val style: TextStyle
        get() =
            TextStyle(
                fontFamily = family,
                fontWeight = weight,
                fontSize = ramp.size,
                lineHeight = ramp.lineHeight,
                letterSpacing = 0.sp
            )
}
