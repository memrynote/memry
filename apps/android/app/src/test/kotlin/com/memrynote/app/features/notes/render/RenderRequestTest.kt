package com.memrynote.app.features.notes.render

import com.memrynote.app.features.notes.render.RenderRequest.Diagram
import com.memrynote.app.features.notes.render.RenderRequest.Kind
import com.memrynote.app.features.notes.render.RenderRequest.Math
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class RenderRequestTest {
    @Test
    fun keysDistinguishOnlyInputsThatChangeThePicture() {
        val diagram = Diagram("x", true)
        val math = Math("x", "black", 17f)
        assertEquals(diagram, Diagram("x", true))
        assertNotEquals(diagram, diagram.copy(dark = false))
        assertNotEquals(diagram, Diagram("y", true))
        assertNotEquals(math, math.copy(ink = "white"))
        assertNotEquals(math, math.copy(size = 34f))
        assertNotEquals(math, diagram)
    }

    @Test
    fun mathAndDiagramHaveDifferentWebViewFloorsAndBothRequireMessaging() {
        for (version in listOf(null, 85, 86, 97, 98)) {
            assertEquals(version in listOf(86, 97, 98), Kind.MATH.supported(version, true))
            assertEquals(version == 98, Kind.DIAGRAM.supported(version, true))
            assertEquals(false, Kind.MATH.supported(version, false))
            assertEquals(false, Kind.DIAGRAM.supported(version, false))
        }
    }

    @Test
    fun drawingUsesDeviceResolutionWithinTheBitmapBudget() {
        assertEquals(3f, bitmapScale(10f, 20f, 3f), 0f)
        assertEquals(1.2909944f, bitmapScale(2000f, 2400f, 3f), 0.00001f)
        assertEquals(1f, bitmapScale(10f, 4096f, 3f), 0f)
    }

    @Test
    fun pageCallsTakeAtMostTwentyFourOfTheFirstKind() {
        val math = (1..25).map { Math(it.toString(), "black", 17f) }
        val diagram = Diagram("graph TD; A-->B", false)
        val queue = (listOf(math.first(), diagram) + math.drop(1)).toMutableList()
        val batch = queue.nextBatch()
        assertEquals(math.take(24), batch)
        queue.removeAll(batch)
        assertEquals(listOf(diagram), queue.nextBatch())
        queue.remove(diagram)
        assertEquals(listOf(math.last()), queue.nextBatch())
    }
}
