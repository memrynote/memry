package com.memrynote.app.device.text

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.core.text.NameOrder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class NameOrderTest {
    @Test
    fun finderComparatorOrdersNumericallyAndCaseInsensitivelyWithAndroidIcu() {
        val sorted = listOf("Note 10", "Note 2", "Note 1", "Banana", "apple").sortedWith(NameOrder.finder)
        assertEquals(listOf("apple", "Banana", "Note 1", "Note 2", "Note 10"), sorted)
        assertTrue(NameOrder.finder.compare("Note 2", "Note 10") < 0)
        assertTrue(NameOrder.finder.compare("apple", "Banana") < 0)
    }
}
