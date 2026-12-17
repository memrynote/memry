package com.memrynote.app.ui

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onRoot
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.MainActivity
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AppLaunchTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    @Test
    fun resumesAndComposes() {
        ActivityScenario.launch(MainActivity::class.java).use { activity ->
            assertEquals(Lifecycle.State.RESUMED, activity.state)
            compose.waitUntil(timeoutMillis = 10_000) {
                compose.onAllNodes(isRoot())
                    .fetchSemanticsNodes(atLeastOneRootRequired = false)
                    .isNotEmpty()
            }
            compose.onRoot().assertIsDisplayed()
        }
    }
}
