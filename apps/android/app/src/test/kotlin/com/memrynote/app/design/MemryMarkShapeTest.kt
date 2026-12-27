package com.memrynote.app.design

import androidx.compose.ui.geometry.Size
import org.junit.Assert.assertEquals
import org.junit.Test

class MemryMarkShapeTest {
    @Test
    fun outlineBoundsPreserveSourceAspectRatioAndCentering() {
        val boxes =
            listOf(
                Size(680f, 547f),
                Size(200f, 200f),
                Size(400f, 100f),
                Size(100f, 400f)
            )
        val expectedRatio = 680f / 547f

        for (box in boxes) {
            val bounds = MemryMarkShape.geometry(box).bounds
            val actualRatio = bounds.width / bounds.height
            assertEquals("Aspect ratio drift for $box", expectedRatio, actualRatio, 0.005f)
            assertEquals("Horizontal centering for $box", box.width / 2f, bounds.center.x, 0.5f)
            assertEquals("Vertical centering for $box", box.height / 2f, bounds.center.y, 1.0f)
        }
    }
}
