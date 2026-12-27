package com.memrynote.app.ui.design

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.unit.Density
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.design.gallery.GalleryScreen
import com.memrynote.app.design.gallery.GallerySection
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DesignTouchTargetAndScalingUiTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun everyClickableNodeInEveryGallerySectionMeets48DpFloor() {
        var currentSection by mutableStateOf(GallerySection.COLORS)
        var densityPx = 1f

        compose.setContent {
            densityPx = LocalDensity.current.density
            MemryTheme {
                GalleryScreen(section = currentSection)
            }
        }

        val minPx = (48f - 0.5f) * densityPx
        for (section in GallerySection.entries) {
            compose.runOnIdle { currentSection = section }
            compose.waitForIdle()
            val clickableNodes =
                compose
                    .onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsActions.OnClick), useUnmergedTree = false)
                    .fetchSemanticsNodes()

            for (node in clickableNodes) {
                val width = node.size.width.toFloat()
                val height = node.size.height.toFloat()
                if (width <= 0f || height <= 0f) continue
                assertTrue(
                    "Section ${section.key}: clickable node #${node.id} " +
                        "(${width / densityPx}dp x ${height / densityPx}dp) is below 48dp",
                    width >= minPx && height >= minPx
                )
            }
        }
    }

    @Test
    fun noTextNodeIsClippedInsideItsParentAtFontScale2() {
        var currentSection by mutableStateOf(GallerySection.COLORS)

        compose.setContent {
            val base = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(base.density, fontScale = 2.0f)) {
                MemryTheme {
                    GalleryScreen(section = currentSection)
                }
            }
        }

        for (section in GallerySection.entries) {
            compose.runOnIdle { currentSection = section }
            compose.waitForIdle()
            val textNodes =
                compose
                    .onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.Text), useUnmergedTree = true)
                    .fetchSemanticsNodes()

            for (node in textNodes) {
                assertNodeWithinParent(section, node)
            }
        }
    }

    private fun assertNodeWithinParent(section: GallerySection, node: SemanticsNode) {
        val parent = node.parent ?: return
        val childBounds = node.boundsInRoot
        val parentBounds = parent.boundsInRoot
        val hasArea =
            childBounds.width > 0f &&
                childBounds.height > 0f &&
                parentBounds.width > 0f &&
                parentBounds.height > 0f
        val overlapsParent =
            childBounds.bottom > parentBounds.top && childBounds.top < parentBounds.bottom
        if (!hasArea || !overlapsParent) return

        val tolerance = 2f
        val label = node.config[SemanticsProperties.Text].joinToString(" ") { it.text }
        assertTrue(
            "Section ${section.key}: text '$label' clipped horizontally " +
                "(child=$childBounds, parent=$parentBounds)",
            childBounds.left >= parentBounds.left - tolerance &&
                childBounds.right <= parentBounds.right + tolerance
        )
        assertTrue(
            "Section ${section.key}: text '$label' clipped vertically " +
                "(child=$childBounds, parent=$parentBounds)",
            childBounds.top >= parentBounds.top - tolerance &&
                childBounds.bottom <= parentBounds.bottom + tolerance
        )
    }
}
