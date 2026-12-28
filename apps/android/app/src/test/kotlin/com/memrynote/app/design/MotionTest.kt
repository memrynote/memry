package com.memrynote.app.design

import androidx.compose.animation.core.SnapSpec
import androidx.compose.animation.core.TweenSpec
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MotionTest {
    @Test
    fun localReduceMotionCompositionLocalIsExposedForThemeHoisting() {
        assertNotNull(LocalReduceMotion)
    }

    @Test
    fun reduceMotionReturnsSnapAndNormalReturnsTweenWithMotionDuration() {
        for (motion in Tokens.Motion.entries) {
            for (curve in Tokens.Curve.entries) {
                val reduced = Tokens.animationSpec<Float>(motion, curve, reduceMotion = true)
                assertTrue(
                    "Expected SnapSpec for $motion/$curve under reduceMotion",
                    reduced is SnapSpec
                )

                val normal = Tokens.animationSpec<Float>(motion, curve, reduceMotion = false)
                assertTrue(
                    "Expected TweenSpec for $motion/$curve when motion is enabled",
                    normal is TweenSpec
                )
                val tween = normal as TweenSpec
                assertEquals(motion.millis, tween.durationMillis)
                assertEquals(curve.easing, tween.easing)
            }
        }
    }
}
