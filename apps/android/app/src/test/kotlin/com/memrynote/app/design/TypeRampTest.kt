package com.memrynote.app.design

import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.sp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class TypeRampTest {
    @Test
    fun rampStepsAreOrderedDescendingInSp() {
        val steps = TypeRole.Ramp.entries
        assertEquals(10, steps.size)
        for (step in steps) {
            assertTrue("${step.name} size must be sp", step.size.isSp)
            assertTrue("${step.name} lineHeight must be sp", step.lineHeight.isSp)
            assertTrue("${step.name} lineHeight must exceed size", step.lineHeight.value > step.size.value)
        }
        val sizes = steps.map { it.size.value }
        assertEquals(sizes.sortedDescending(), sizes)
        assertEquals(steps.size, sizes.toSet().size)
    }

    @Test
    fun bodyHeadingsAreSixDistinctDescendingStepsBelowScreenTitle() {
        val sizes = (1..6).map { Tokens.Typography.bodyHeading(it).ramp.size.value }
        assertEquals(6, sizes.toSet().size)
        assertEquals(sizes.sortedDescending(), sizes)
        assertTrue(sizes.first() < Tokens.Typography.screenTitle.ramp.size.value)

        assertEquals(Tokens.Typography.bodyHeading(1), Tokens.Typography.bodyHeading(0))
        assertEquals(Tokens.Typography.bodyHeading(6), Tokens.Typography.bodyHeading(9))
    }

    @Test
    fun namedRolesCarryDocumentedFamiliesAndZeroTracking() {
        val roles =
            listOf(
                Tokens.Typography.screenTitle,
                Tokens.Typography.sectionTitle,
                Tokens.Typography.heading,
                Tokens.Typography.body,
                Tokens.Typography.supporting,
                Tokens.Typography.label,
                Tokens.Typography.caption,
                Tokens.Typography.editorial,
                Tokens.Typography.welcomeHeadline,
                Tokens.Typography.recoveryMaterial,
                Tokens.Typography.technicalCaption
            )
        assertEquals(11, roles.size)
        for (role in roles) {
            assertEquals(0.sp, role.style.letterSpacing)
            assertTrue(role.style.fontSize.isSp)
        }
        assertEquals(FontFamily.Monospace, Tokens.Typography.recoveryMaterial.family)
        assertEquals(FontFamily.Monospace, Tokens.Typography.technicalCaption.family)
        assertEquals(FontFamily.Serif, Tokens.Typography.editorial.family)
        assertEquals(FontFamily.Serif, Tokens.Typography.welcomeHeadline.family)
        assertEquals(TypeRole.Ramp.SCREEN_TITLE, Tokens.Typography.welcomeHeadline.ramp)
    }

    @Test
    fun styleIsStoredValReturningSameTextStyleInstanceWithoutBreakingDataEquality() {
        assertSame(Tokens.Typography.body.style, Tokens.Typography.body.style)
        val first = TypeRole(TypeRole.Ramp.BODY)
        val second = TypeRole(TypeRole.Ramp.BODY)
        assertEquals(first, second)
        assertEquals(first.hashCode(), second.hashCode())
        assertEquals(first.style, second.style)
        assertSame(first.style, first.style)
    }
}
