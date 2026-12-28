package com.memrynote.app.design

import androidx.compose.material3.CheckboxColors
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.NavigationBarItemColors
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.RadioButtonColors
import androidx.compose.material3.RadioButtonDefaults
import androidx.compose.material3.SliderColors
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.SwitchColors
import androidx.compose.material3.SwitchDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

object MemryDefaults {
    @Composable
    fun switchColors(): SwitchColors = SwitchDefaults.colors(
        checkedThumbColor = Tokens.Tint.foreground.color,
        checkedTrackColor = Tokens.Tint.base.color,
        checkedBorderColor = Color.Transparent,
        checkedIconColor = Tokens.Tint.base.color,
        uncheckedThumbColor = Tokens.Text.secondary.color,
        uncheckedTrackColor = Tokens.Canvas.surfaceActive.color,
        uncheckedBorderColor = Tokens.Line.focus.color
    )

    @Composable
    fun checkboxColors(): CheckboxColors = CheckboxDefaults.colors(
        checkedColor = Tokens.Tint.base.color,
        checkmarkColor = Tokens.Tint.foreground.color,
        uncheckedColor = Tokens.Line.focus.color
    )

    @Composable
    fun radioButtonColors(): RadioButtonColors = RadioButtonDefaults.colors(
        selectedColor = Tokens.Tint.base.color,
        unselectedColor = Tokens.Line.focus.color
    )

    @Composable
    fun sliderColors(): SliderColors = SliderDefaults.colors(
        thumbColor = Tokens.Tint.base.color,
        activeTrackColor = Tokens.Tint.base.color,
        inactiveTrackColor = Tokens.Canvas.surfaceActive.color,
        activeTickColor = Tokens.Tint.foreground.color,
        inactiveTickColor = Tokens.Text.tertiary.color
    )

    @Composable
    fun navigationBarItemColors(): NavigationBarItemColors = NavigationBarItemDefaults.colors(
        selectedIconColor = Tokens.Text.tint.color,
        selectedTextColor = Tokens.Text.tint.color,
        indicatorColor = Tokens.Canvas.surfaceActive.color,
        unselectedIconColor = Tokens.Text.secondary.color,
        unselectedTextColor = Tokens.Text.secondary.color
    )
}
