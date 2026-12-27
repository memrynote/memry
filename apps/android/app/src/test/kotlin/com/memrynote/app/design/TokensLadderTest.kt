package com.memrynote.app.design

import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TokensLadderTest {
    @Test
    fun spacingFollowsFourBaseAndEightGroupingRhythm() {
        val grouping =
            listOf(
                Tokens.Space.small,
                Tokens.Space.medium,
                Tokens.Space.inset,
                Tokens.Space.section,
                Tokens.Space.screenInline,
                Tokens.Space.screenBlock
            )
        for (value in listOf(Tokens.Space.tight) + grouping) {
            assertTrue("$value must be positive", value > 0.dp)
            assertEquals("$value must sit on 4 dp base", 0f, value.value % 4f)
        }
        for (value in grouping.filter { it != Tokens.Space.medium }) {
            assertEquals("$value must sit on 8 dp rhythm", 0f, value.value % 8f)
        }
        assertTrue(Tokens.Space.screenInline in 24.dp..32.dp)
        assertTrue(Tokens.Space.screenBlock in 32.dp..48.dp)
    }

    @Test
    fun radiusLadderIsOrderedAndMatchesDocumentedRoles() {
        val ladder =
            listOf(
                Tokens.Radius.small,
                Tokens.Radius.control,
                Tokens.Radius.card,
                Tokens.Radius.panel,
                Tokens.Radius.container
            )
        assertEquals(ladder.sorted(), ladder)
        assertEquals(listOf(6.dp, 8.dp, 12.dp, 16.dp, 20.dp), ladder)
    }

    @Test
    fun durationLadderIsOrderedAndBounded() {
        val ladder = Tokens.Motion.entries.map { it.millis }
        assertEquals(listOf(100, 150, 200, 300, 400), ladder)
        assertEquals(ladder.sorted(), ladder)
        assertTrue(ladder.all { it <= 400 })
    }

    @Test
    fun sizeTokensMeetTouchFloorAndMeasureCaps() {
        assertTrue(Tokens.Size.minimumHitArea >= 48.dp)
        assertTrue(Tokens.Size.actionHeight >= Tokens.Size.minimumHitArea)
        assertEquals(1.dp, Tokens.Size.hairline)
        assertEquals(32.dp, Tokens.Size.pill)
        assertEquals(160.dp, Tokens.Size.coverHeight)
        assertEquals(720.dp, Tokens.Size.reading)
        assertEquals(560.dp, Tokens.Size.form)
    }
}
