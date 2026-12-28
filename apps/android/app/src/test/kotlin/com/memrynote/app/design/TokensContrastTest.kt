package com.memrynote.app.design

import androidx.compose.ui.graphics.Color
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TokensContrastTest {
    private val surfaces =
        listOf(
            "canvas" to Tokens.Canvas.background,
            "surface" to Tokens.Canvas.surface,
            "surfaceActive" to Tokens.Canvas.surfaceActive
        )

    private val inks =
        listOf(
            "text.primary" to Tokens.Text.primary,
            "text.secondary" to Tokens.Text.secondary,
            "text.tertiary" to Tokens.Text.tertiary,
            "interaction.destructive" to Tokens.Interaction.destructive
        )

    @Test
    fun contrastFormulaMatchesWcagEndpointsAndThreshold() {
        assertEquals(21.0, AdaptiveColor.contrast(0x00_00_00L, 0xFF_FF_FFL), 0.001)
        assertEquals(1.0, AdaptiveColor.contrast(0xFF_FF_FFL, 0xFF_FF_FFL), 0.001)
        assertEquals(
            AdaptiveColor.contrast(0x00_00_00L, 0xFF_FF_FFL),
            AdaptiveColor.contrast(0xFF_FF_FFL, 0x00_00_00L),
            0.0001
        )
        assertEquals(4.6075, AdaptiveColor.contrast(0x75_75_75L, 0xFF_FF_FFL), 0.001)
    }

    @Test
    fun textAndDestructiveInksClearAaOnEverySurface() {
        for (dark in listOf(false, true)) {
            val mode = if (dark) "dark" else "light"
            for ((inkName, ink) in inks) {
                for ((surfaceName, surface) in surfaces) {
                    val ratio = contrast(ink, surface, dark)
                    assertTrue(
                        "$inkName on $surfaceName in $mode is $ratio (< $READABLE)",
                        ratio >= READABLE
                    )
                }
            }
        }
    }

    @Test
    fun contentInksClearAaOnEverySurfaceAndEveryContentFill() {
        for (dark in listOf(false, true)) {
            val mode = if (dark) "dark" else "light"
            for (name in Tokens.Content.names) {
                val ink = Tokens.Content.ink(name)
                assertNotNull("Missing content ink for $name", ink)
                for ((surfaceName, surface) in surfaces) {
                    val ratio = contrast(ink!!, surface, dark)
                    assertTrue(
                        "content ink $name on $surfaceName in $mode is $ratio (< $READABLE)",
                        ratio >= READABLE
                    )
                }
            }
            for (fillName in Tokens.Content.names) {
                val fill = Tokens.Content.fill(fillName)
                assertNotNull("Missing content fill for $fillName", fill)
                val primaryRatio = contrast(Tokens.Text.primary, fill!!, dark)
                assertTrue(
                    "text.primary on fill $fillName in $mode is $primaryRatio (< $READABLE)",
                    primaryRatio >= READABLE
                )
                for (inkName in Tokens.Content.names) {
                    val ink = Tokens.Content.ink(inkName)!!
                    val ratio = contrast(ink, fill, dark)
                    assertTrue(
                        "content ink $inkName on fill $fillName in $mode is $ratio (< $READABLE)",
                        ratio >= READABLE
                    )
                }
            }
        }
    }

    @Test
    fun calendarMetaInksClearAaOnTheirSurface() {
        val hues =
            listOf(
                "indigo" to Tokens.Calendar.indigo,
                "violet" to Tokens.Calendar.violet,
                "green" to Tokens.Calendar.green,
                "cyan" to Tokens.Calendar.cyan,
                "amber" to Tokens.Calendar.amber,
                "pink" to Tokens.Calendar.pink
            )
        for (dark in listOf(false, true)) {
            val mode = if (dark) "dark" else "light"
            for ((name, hue) in hues) {
                val ratio = contrast(hue.meta, hue.surface, dark)
                assertTrue(
                    "calendar.$name.meta on surface in $mode is $ratio (< $READABLE)",
                    ratio >= READABLE
                )
            }
        }
    }

    @Test
    fun focusBoundaryAndFilledActionsClearContrastFloors() {
        for (dark in listOf(false, true)) {
            val mode = if (dark) "dark" else "light"
            for ((surfaceName, surface) in surfaces) {
                val focusRatio = contrast(Tokens.Line.focus, surface, dark)
                assertTrue(
                    "line.focus on $surfaceName in $mode is $focusRatio (< $DISTINGUISHABLE)",
                    focusRatio >= DISTINGUISHABLE
                )
                val selectedRatio = contrast(Tokens.Line.selected, surface, dark)
                assertTrue(
                    "line.selected on $surfaceName in $mode is $selectedRatio (< $DISTINGUISHABLE)",
                    selectedRatio >= DISTINGUISHABLE
                )
            }
            val actionRatio =
                contrast(Tokens.Interaction.actionForeground, Tokens.Interaction.actionFill, dark)
            assertTrue(
                "actionForeground on actionFill in $mode is $actionRatio (< $READABLE)",
                actionRatio >= READABLE
            )
            val defaultAccent = AccentColor.palette(AccentColor.DEFAULT_HEX)
            val tintRatio = contrast(defaultAccent.foreground, defaultAccent.fill, dark)
            assertTrue(
                "tint.foreground on tint.base in $mode is $tintRatio (< $READABLE)",
                tintRatio >= READABLE
            )
        }
    }

    @Test
    fun unknownAndDefaultContentColourNamesResolveToNull() {
        assertNull(Tokens.Content.ink("chartreuse"))
        assertNull(Tokens.Content.fill("chartreuse"))
        assertNull(Tokens.Content.ink("default"))
        assertNull(Tokens.Content.fill("default"))
        assertEquals(9, Tokens.Content.names.size)
    }

    @Test
    fun darkModeDiffersFromLightForSurfacesTextAndBorder() {
        val mustDiffer =
            surfaces +
                listOf(
                    "text.primary" to Tokens.Text.primary,
                    "text.secondary" to Tokens.Text.secondary,
                    "text.tertiary" to Tokens.Text.tertiary,
                    "line.border" to Tokens.Line.border
                )
        for ((name, token) in mustDiffer) {
            assertNotEquals("$name must differ between light and dark", token.light, token.dark)
            assertNotEquals(
                "$name resolved color must differ between light and dark",
                token.resolve(dark = false),
                token.resolve(dark = true)
            )
        }
    }

    @Test
    fun memryColorSchemeMapsSemanticRolesAndKeepsInverseSurfaceDark() {
        val accent = AccentColor.palette(AccentColor.DEFAULT_HEX)
        val light = memryColorScheme(dark = false, accent = accent)
        val dark = memryColorScheme(dark = true, accent = accent)

        assertEquals(Color.Transparent, light.surfaceTint)
        assertEquals(Color.Transparent, dark.surfaceTint)
        assertEquals(Tokens.Canvas.surfaceActive.resolve(dark = true), light.inverseSurface)
        assertEquals(Tokens.Canvas.surfaceActive.resolve(dark = true), dark.inverseSurface)
        assertEquals(Tokens.Text.primary.resolve(dark = true), light.inverseOnSurface)
        assertEquals(accent.ink.resolve(dark = true), light.inversePrimary)
        assertEquals(accent.ink.resolve(dark = false), light.primary)
        assertEquals(accent.fill.resolve(dark = false), light.primaryContainer)
        assertEquals(accent.foreground.resolve(dark = false), light.onPrimaryContainer)
        assertEquals(Tokens.Line.focus.resolve(dark = false), light.outline)
        assertEquals(Tokens.Line.border.resolve(dark = false), light.outlineVariant)
    }

    private fun contrast(ink: AdaptiveColor, surface: AdaptiveColor, dark: Boolean): Double {
        val fg = if (dark) ink.dark else ink.light
        val bg = if (dark) surface.dark else surface.light
        return AdaptiveColor.contrast(fg, bg)
    }

    private companion object {
        const val READABLE = 4.5
        const val DISTINGUISHABLE = 3.0
    }
}
