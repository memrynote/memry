package com.memrynote.app.features.notes.cover

import androidx.activity.ComponentActivity
import androidx.compose.material3.Text
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.features.notes.page.NoteCoverValue
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class NoteCoverPickerTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun marksCurrentWashAndOffersNoUnwiredSources() {
        val changes = mutableListOf<String?>()
        compose.setContent {
            MemryTheme {
                NoteCoverPickerSheet(
                    NoteCoverValue.of("""{"ref":"wash:sage"}"""),
                    uploader = null,
                    preparing = false,
                    unreadable = false,
                    onPicked = {},
                    apply = { changes.add(it) },
                    cancel = {}
                )
            }
        }
        compose.onNodeWithText("Choose from Photos").assertDoesNotExist()
        compose.onNodeWithText("Choose from Files").assertDoesNotExist()
        compose.onNodeWithContentDescription("Sage wash").assertIsSelected()
        compose.onNodeWithContentDescription("Plum wash").performClick()
        compose.onNodeWithText("Remove cover").performClick()
        assertEquals(listOf("wash:plum", null), changes)
    }

    @Test
    fun previewsWholePercentAndOnlySavesChangedFocus() {
        val changes = mutableListOf<Double>()
        val cover = requireNotNull(NoteCoverValue.of("""{"ref":"image.jpg","focus":24}"""))
        compose.setContent {
            MemryTheme {
                NoteCoverRepositionSheet(cover, cancel = {}, save = { changes.add(it) }) { Text("preview $it") }
            }
        }
        compose.onNodeWithText("Save").performClick()
        compose.onNodeWithContentDescription("Vertical position of the cover")
            .performSemanticsAction(SemanticsActions.SetProgress) { it(72f) }
        compose.onNodeWithText("preview 72").assertExists()
        compose.onNodeWithText("Save").performClick()
        assertEquals(listOf(0.72), changes)
    }
}
