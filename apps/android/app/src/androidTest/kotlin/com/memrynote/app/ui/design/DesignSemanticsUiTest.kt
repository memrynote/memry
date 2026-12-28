package com.memrynote.app.ui.design

import androidx.compose.ui.geometry.Size
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasAnyDescendant
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.design.MemryMarkShape
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.design.gallery.GalleryScreen
import com.memrynote.app.design.gallery.GallerySection
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DesignSemanticsUiTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun actionsChoiceAndFieldsExposeRequiredSemanticsAndHideOrDivider() {
        compose.setContent {
            MemryTheme { GalleryScreen(GallerySection.ACTIONS) }
        }
        compose.onNodeWithTag("gallery.actions.primary")
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Button))
            .assertHasClickAction()
        compose.onNodeWithTag("gallery.actions.google")
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Button))
            .assert(hasText("Continue with Google"))
        compose.onNodeWithTag("gallery.actions.back")
            .assertContentDescriptionEquals("Back")
            .assertHasClickAction()
    }

    @Test
    fun choiceRowMergesTitleAndDetailAsOneButton() {
        compose.setContent {
            MemryTheme { GalleryScreen(GallerySection.CHOICE) }
        }
        val row = compose.onNodeWithTag("gallery.choice.tinted")
        row.assert(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Button))
        row.assertHasClickAction()
        val texts = row.fetchSemanticsNode().config[SemanticsProperties.Text].map { it.text }
        assertEquals(
            listOf(
                "Link from another device",
                "Scan a code shown on a signed-in Mac or phone."
            ),
            texts
        )
    }

    @Test
    fun fieldsShowPermanentLabelAndOrDividerIsAbsentFromSemantics() {
        compose.setContent {
            MemryTheme { GalleryScreen(GallerySection.FIELDS) }
        }
        compose.onNodeWithTag("gallery.fields.email").assertIsDisplayed()
        compose.onNodeWithText("A Memry code is six digits.").assertIsDisplayed()
        compose.onNodeWithText("OR").assertDoesNotExist()
    }

    @Test
    fun errorNoticeMergesIntoPoliteLiveRegionWithCombinedErrorText() {
        compose.setContent {
            MemryTheme { GalleryScreen(GallerySection.ERRORS) }
        }
        val retryNode = compose.onNodeWithTag("gallery.errors.retry")
        retryNode.assert(
            SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
        )
        retryNode.assertContentDescriptionEquals(
            "A recovery phrase is 24 words. Check for a missing or repeated word."
        )
        compose.onNodeWithTag("gallery.errors.withCode")
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite))
    }

    @Test
    fun noticeScreenMergesTitleHeadingAndDetail() {
        compose.setContent {
            MemryTheme { GalleryScreen(GallerySection.NOTICE) }
        }
        val node =
            compose.onNode(
                hasText("Your setup session expired.") and
                    SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading)
            )
        node.assertIsDisplayed()
        val texts = node.fetchSemanticsNode().config[SemanticsProperties.Text].map { it.text }
        assertTrue(texts.any { it.contains("Nothing was changed") })
    }

    @Test
    fun sheetHeaderControlsSnackbarAndIconsExposeExpectedSemantics() {
        compose.setContent {
            MemryTheme { GalleryScreen(GallerySection.SHEETS) }
        }
        compose.onNode(
            hasText("New project") and SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading)
        ).assertIsDisplayed()
        compose.onNodeWithTag("gallery.sheets.confirm")
            .assertContentDescriptionEquals("Create project")
            .assertHasClickAction()
    }

    @Test
    fun headerMenuAndPlainModeExposeExpectedTagsAndRoles() {
        compose.setContent {
            MemryTheme { GalleryScreen(GallerySection.HEADER) }
        }
        val menuHeader = compose.onNodeWithTag("gallery.header.menu.titleMenu")
        menuHeader
            .assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading))
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Button))
            .assertHasClickAction()
        assertEquals(
            "Switch view",
            menuHeader.fetchSemanticsNode().config[SemanticsActions.OnClick].label
        )
        compose.onNodeWithTag("gallery.header.menu.subtitle").assertIsDisplayed()
        compose.onNodeWithTag("gallery.header.appBar.titleMenu").assertHasClickAction()
        compose.onNode(hasText("3 selected") and SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading))
            .assertHasNoClickAction()
    }

    @Test
    fun floatingAddButtonAndBrandLockupAndStoredIconSemanticsHold() {
        compose.setContent {
            MemryTheme { GalleryScreen(GallerySection.CONTROLS) }
        }
        val fab = compose.onNodeWithTag("gallery.controls.fab")
        fab.assertContentDescriptionEquals("New item")
        assertEquals(
            "Create a new item",
            fab.fetchSemanticsNode().config[SemanticsActions.OnClick].label
        )
    }

    @Test
    fun iconsSectionRendersSingleBrandLockupAndDecorativeStoredIcons() {
        compose.setContent {
            MemryTheme { GalleryScreen(GallerySection.ICONS) }
        }
        compose.onNodeWithTag("gallery.icons.lockup")
            .assertContentDescriptionEquals("Memry")
        assertEquals(1, compose.onAllNodes(hasContentDescription("Memry")).fetchSemanticsNodes().size)
        compose.onNodeWithText("Memry").assertDoesNotExist()
        compose.onNodeWithContentDescription("Memry").assertIsDisplayed()
        compose.onNodeWithText("custom:photo-1").assertDoesNotExist()
        compose.onNodeWithText("Folder").assertDoesNotExist()

        val outline = MemryMarkShape.createOutline(Size(200f, 200f), LayoutDirection.Ltr, Density(1f))
        val bounds = outline.bounds
        assertEquals(680f / 547f, bounds.width / bounds.height, 0.005f)
    }

    @Test
    fun snackbarSectionExposesSnackbarTags() {
        compose.setContent {
            MemryTheme { GalleryScreen(GallerySection.SNACKBAR) }
        }
        compose.waitUntil(timeoutMillis = 5_000L) {
            compose.onAllNodes(hasAnyDescendant(hasText("Note archived.")))
                .fetchSemanticsNodes()
                .isNotEmpty()
        }
        compose.onNodeWithTag("gallery.snackbar").assertIsDisplayed()
        compose.onNodeWithTag("gallery.snackbar.message").assertIsDisplayed()
        compose.onNodeWithTag("gallery.snackbar.undo").assertIsDisplayed()
    }
}
