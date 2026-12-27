package com.memrynote.app.ui.design

import android.content.Intent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.Density
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.design.Appearance
import com.memrynote.app.design.EmojiCategory
import com.memrynote.app.design.EmojiPickerSheet
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.design.ThemeChoice
import com.memrynote.app.design.UndoSnackbarHost
import com.memrynote.app.design.gallery.DesignGalleryActivity
import com.memrynote.app.design.gallery.GalleryScreen
import com.memrynote.app.design.gallery.GallerySection
import com.memrynote.app.design.showUndo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DesignRenderAndInteractionsUiTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun errorsSectionPixelsDifferBetweenLightAndDarkAndFontScale1And2() {
        var theme by mutableStateOf(ThemeChoice.LIGHT)
        var scale by mutableFloatStateOf(1.0f)

        compose.setContent {
            val base = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(base.density, fontScale = scale)) {
                MemryTheme(appearance = Appearance(theme = theme)) {
                    Box(modifier = Modifier.testTag("capture.target")) {
                        GalleryScreen(GallerySection.ERRORS)
                    }
                }
            }
        }

        val light1 = compose.onNodeWithTag("capture.target").captureToImage()

        compose.runOnIdle { theme = ThemeChoice.DARK }
        compose.waitForIdle()
        val dark1 = compose.onNodeWithTag("capture.target").captureToImage()

        compose.runOnIdle {
            theme = ThemeChoice.LIGHT
            scale = 2.0f
        }
        compose.waitForIdle()
        val light2 = compose.onNodeWithTag("capture.target").captureToImage()

        assertTrue("Light and dark renders of errors section must differ", bitmapsDiffer(light1, dark1))
        assertTrue("Font scale 1.0 and 2.0 renders of errors section must differ", bitmapsDiffer(light1, light2))
    }

    @Test
    fun emojiPickerReturnsChosenEmojiAndNullForRemove() {
        val sample =
            listOf(
                EmojiCategory(
                    id = "nature",
                    entries =
                        listOf(
                            EmojiCategory.Entry("\uD83C\uDF31", "seedling plant"),
                            EmojiCategory.Entry("\uD83D\uDC31", "cat")
                        )
                )
            )
        var current by mutableStateOf<String?>("\uD83C\uDF31")
        var chosen: String? = "unset"

        compose.setContent {
            MemryTheme {
                EmojiPickerSheet(
                    current = current,
                    onChoose = { chosen = it },
                    onDismiss = {},
                    categoriesOverride = sample
                )
            }
        }

        compose.onNodeWithContentDescription("\uD83D\uDC31").performClick()
        assertEquals("\uD83D\uDC31", chosen)

        compose.onNodeWithText("Remove").performClick()
        assertNull(chosen)

        compose.runOnIdle { current = null }
        compose.waitForIdle()
        compose.onNodeWithText("Remove").assertIsNotEnabled()
    }

    @Test
    fun showUndoReturnsTrueOnUndoAndFalseOnTimeout() {
        var undoResult by mutableStateOf<Boolean?>(null)
        var trigger by mutableStateOf(0)

        compose.setContent {
            val hostState = remember { SnackbarHostState() }
            LaunchedEffect(trigger) {
                if (trigger == 1) {
                    undoResult = hostState.showUndo("Deleted note.", "Undo", SnackbarDuration.Long)
                } else if (trigger == 2) {
                    undoResult = hostState.showUndo("Archived note.", "Undo", SnackbarDuration.Short)
                }
            }
            MemryTheme {
                Scaffold(snackbarHost = { UndoSnackbarHost(hostState, tag = "test.undo") }) { insets ->
                    Box(modifier = Modifier.padding(insets))
                }
            }
        }

        compose.runOnIdle { trigger = 1 }
        compose.waitUntil(timeoutMillis = 5_000L) {
            compose.onAllNodes(hasTestTag("test.undo.undo"))
                .fetchSemanticsNodes()
                .isNotEmpty()
        }
        compose.onNodeWithTag("test.undo.undo").performClick()
        compose.waitUntil(timeoutMillis = 5_000L) { undoResult != null }
        assertTrue(undoResult == true)

        compose.runOnIdle {
            undoResult = null
            trigger = 2
        }
        compose.waitUntil(timeoutMillis = 10_000L) { undoResult != null }
        assertFalse(undoResult == true)
    }

    @Test
    fun galleryActivityLaunchesWithIntentExtras() {
        val intent =
            Intent(ApplicationProvider.getApplicationContext(), DesignGalleryActivity::class.java).apply {
                putExtra(DesignGalleryActivity.EXTRA_SECTION, "colors")
                putExtra(DesignGalleryActivity.EXTRA_THEME, "dark")
                putExtra(DesignGalleryActivity.EXTRA_ACCENT, "#6366f1")
            }
        ActivityScenario.launch<DesignGalleryActivity>(intent).use {
            compose.onNodeWithTag("gallery.section.colors").assertIsDisplayed()
        }
    }

    private fun bitmapsDiffer(first: ImageBitmap, second: ImageBitmap): Boolean {
        val a = first.asAndroidBitmap()
        val b = second.asAndroidBitmap()
        var differs = a.width != b.width || a.height != b.height
        val stepX = maxOf(1, a.width / 64)
        val stepY = maxOf(1, a.height / 64)
        var y = 0
        while (!differs && y < a.height) {
            var x = 0
            while (!differs && x < a.width) {
                if (a.getPixel(x, y) != b.getPixel(x, y)) {
                    differs = true
                }
                x += stepX
            }
            y += stepY
        }
        return differs
    }
}
