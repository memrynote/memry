package com.memrynote.app.ui

import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.core.AndroidErrorStrings
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.editor.metadata.CoreNoteMetadataWriter
import com.memrynote.app.editor.metadata.NoteMetadataModel
import com.memrynote.app.editor.metadata.NoteMetadataSection
import com.memrynote.app.editor.metadata.NotePropertyKind
import com.memrynote.app.editor.metadata.NoteTitleField
import com.memrynote.app.features.notes.CoreNotesReader
import com.memrynote.app.features.notes.CoreNotesWriter
import com.memrynote.app.features.notes.NoteRoute
import com.memrynote.app.features.notes.NotesTelemetry
import com.memrynote.app.features.notes.page.ActionFailureDialog
import com.memrynote.app.features.notes.page.NotePageStore
import com.memrynote.app.features.notes.page.VaultLinkIndex
import com.memrynote.app.testing.ScratchVault
import com.memrynote.core.AppPhase
import com.memrynote.core.NoteProperty
import com.memrynote.core.ProjectDraft
import com.memrynote.core.TagField
import com.memrynote.core.TagFieldGroup
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class NoteMetadataTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @get:Rule val scratch = ScratchVault()
    private val scope = CoroutineScope(Dispatchers.Main.immediate)
    private val phase = MutableStateFlow(AppPhase.FOREGROUND)
    private val executor = CoreExecutor()
    private lateinit var page: NotePageStore
    private lateinit var model: NoteMetadataModel
    private var syncs = 0
    private val received = mutableListOf<String>()

    @After
    fun tearDown() {
        scope.cancel()
    }

    private fun open(title: String = "") {
        val vault = scratch.vault
        val writer = CoreNoteMetadataWriter(vault, scratch.secureStore, executor, NotesTelemetry(null))
        val reader = CoreNotesReader(vault, executor)
        val mapping = ErrorMapping(AndroidErrorStrings(compose.activity))
        runBlocking {
            val id = CoreNotesWriter(vault, scratch.secureStore, executor).create(title, null)
            page = NotePageStore(NoteRoute(id), reader, mapping = { mapping }, scope = scope)
            page.reload()
        }
        model = NoteMetadataModel(page, writer, { syncs++ }, phase)
    }

    private fun openTitle(ready: () -> Boolean): InputConnection {
        open()
        lateinit var host: View
        compose.setContent {
            host = LocalView.current
            MemryTheme {
                NoteTitleField(model, "", null, null, true, {}, ready()) { take ->
                    received.add(take(true))
                    assertEquals("", take(true))
                }
            }
        }
        compose.onNodeWithTag("note.title").assertIsFocused()
        return compose.runOnIdle { requireNotNull(host.onCreateInputConnection(EditorInfo())) }
    }

    @Test
    fun compositionReturnStaysInTitleAndDelayedHandoffTakesOnlyTheFollowingKeysOnce() {
        var ready by mutableStateOf(true)
        val connection = openTitle { ready }
        val title = compose.onNodeWithTag("note.title")
        compose.runOnIdle {
            assertTrue(connection.setComposingText("東京", 1))
            assertTrue(connection.performEditorAction(EditorInfo.IME_ACTION_DONE))
        }
        title.assertTextContains("東京").assertIsFocused()
        compose.runOnIdle {
            assertTrue(received.isEmpty())
            assertEquals(0, syncs)
            ready = false
            assertTrue(connection.finishComposingText())
        }
        title.assertTextContains("東京").assertIsFocused().performTextInput(" plan")
        title.assertTextContains("東京 plan")
        title.performImeAction()
        title.performTextInput("first keys")
        compose.runOnIdle {
            assertTrue(received.isEmpty())
            ready = true
        }
        compose.runOnIdle { assertEquals(listOf("first keys"), received) }
        compose.waitUntil(5000) { page.title == "東京 plan" }
        compose.runOnIdle {
            assertEquals(1, syncs)
        }
    }

    @Test
    fun newlineInsideTitleKeepsSuffixAndHandsOffOnlyNewKeys() {
        midTitleReturn { commitText("\n", 1) }
    }

    @Test
    fun doneInsideTitleKeepsSuffixAndHandsOffOnlyNewKeys() {
        midTitleReturn { performEditorAction(EditorInfo.IME_ACTION_DONE) }
    }

    @Test
    fun newlineConfirmingCompositionKeepsTheComposingTitle() {
        val connection = openTitle { true }
        compose.runOnIdle {
            assertTrue(connection.setComposingText("東京", 1))
            assertTrue(connection.commitText("\n", 1))
        }
        compose.onNodeWithTag("note.title").assertTextContains("東京").assertIsFocused()
        compose.runOnIdle {
            assertTrue(received.isEmpty())
            assertEquals(0, syncs)
            model.close()
        }
        compose.waitUntil(5000) { page.title.isNotEmpty() }
        assertEquals("東京", runBlocking { page.reader.list().single().title })
    }

    @Test
    fun compositionImmediatelyAfterNewlineGoesToBodyOnceAndNeverEntersSavedTitle() {
        var ready by mutableStateOf(false)
        val connection = openTitle { ready }
        compose.runOnIdle {
            assertTrue(connection.commitText("F1 paragraph", 1))
            assertTrue(connection.setSelection(7, 7))
            assertTrue(connection.commitText("\n", 1))
            assertTrue(connection.setComposingText("x", 1))
            assertTrue(connection.setComposingText("xy", 1))
            assertTrue(connection.finishComposingText())
        }
        compose.runOnIdle {
            assertTrue(received.isEmpty())
            ready = true
        }
        val field = compose.onNodeWithTag("note.title").fetchSemanticsNode().config[SemanticsProperties.EditableText]
        compose.runOnIdle { model.close() }
        compose.waitUntil(5000) { page.title.isNotEmpty() }
        val saved = runBlocking { page.reader.list().single().title }
        assertEquals(Triple("F1 paragraph", listOf("xy"), "F1 paragraph"), Triple(field.text, received, saved))
    }

    private fun midTitleReturn(submit: InputConnection.() -> Boolean) {
        var ready by mutableStateOf(false)
        val connection = openTitle { ready }
        compose.runOnIdle {
            assertTrue(connection.commitText("F1 paragraph", 1))
            assertTrue(connection.setSelection(7, 7))
            assertTrue(connection.submit())
            assertTrue(connection.commitText("xy", 1))
        }
        compose.runOnIdle {
            assertTrue(received.isEmpty())
            ready = true
        }
        compose.waitUntil(5000) { page.title.isNotEmpty() }
        val saved = runBlocking { page.reader.list().single().title }
        assertEquals("F1 paragraph" to listOf("xy"), saved to received)
        compose.onNodeWithTag("note.title").assertTextContains("F1 paragraph")
    }

    @Test
    fun returnWithoutBodyKeepsBothSidesAndOnlyWritesTypedEdits() {
        val stored = "F1 paragraph"
        open(stored)
        lateinit var host: View
        compose.setContent {
            host = LocalView.current
            // In keyboard mode, clearing focus returns it to the first focusable control.
            MemryTheme { NoteTitleField(model, stored, "icon:Home01Icon", null, false, {}, true, null) }
        }
        val title = compose.onNodeWithTag("note.title")
        fun submit(offset: Int, action: InputConnection.() -> Unit) {
            title.performClick().assertIsFocused()
            compose.runOnIdle {
                val connection = requireNotNull(host.onCreateInputConnection(EditorInfo()))
                assertTrue(connection.setSelection(offset, offset))
                connection.action()
            }
            title.assertIsNotFocused()
        }

        for (separator in listOf("\n", "\r", "\r\n", null)) {
            for (offset in listOf(7, 0, stored.length)) {
                submit(offset) {
                    if (separator == null) {
                        assertTrue(performEditorAction(EditorInfo.IME_ACTION_DONE))
                    } else {
                        assertTrue(commitText(separator, 1))
                    }
                }
                val saved = runBlocking { page.reader.list().single().title }
                assertEquals(stored to 0, saved to compose.runOnIdle { syncs })
                title.assertTextContains(stored)
            }
        }
        submit(7) {
            assertTrue(commitText("X", 1))
            assertTrue(commitText("\r\n", 1))
            assertTrue(commitText("Y", 1))
        }
        compose.runOnIdle { model.close() }
        compose.waitUntil(5000) { page.title == "F1 paraXYgraph" }
        assertEquals("F1 paraXYgraph", runBlocking { page.reader.list().single().title })
        assertEquals(1, syncs)
    }

    @Test
    fun immediateTitleSurvivesBackgroundThenBackAndUnchangedEndsDoNotWrite() {
        open()
        var visible by mutableStateOf(true)
        lateinit var host: View
        compose.setContent {
            host = LocalView.current
            MemryTheme {
                if (visible) NoteTitleField(model, "", null, null, true, {}, false, null)
            }
        }
        val title = compose.onNodeWithTag("note.title").assertIsFocused()
        compose.runOnIdle {
            val connection = requireNotNull(host.onCreateInputConnection(EditorInfo()))
            assertTrue(connection.commitText("Immediate", 1))
            phase.value = AppPhase.BACKGROUND
        }
        compose.waitUntil(5000) { page.title == "Immediate" }
        compose.runOnIdle { phase.value = AppPhase.FOREGROUND }
        title.performTextInput(" title")
        compose.runOnIdle { visible = false }
        compose.waitUntil(5000) { page.title == "Immediate title" }
        compose.runOnIdle { model.close() }
        assertEquals(2, syncs)
        assertEquals("Immediate title", runBlocking { page.reader.list().single().title })
    }

    private fun showMetadata() {
        compose.setContent {
            MemryTheme {
                val data by page.metadata.collectAsState()
                val failure by model.failure.collectAsState()
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    NoteMetadataSection(model, requireNotNull(data), VaultLinkIndex.EMPTY)
                }
                failure?.let { ActionFailureDialog(it, model::dismissFailure) }
            }
        }
    }

    @Test
    fun quickTagAndAllTenAddChoicesReachTheVault() {
        open()
        showMetadata()
        compose.onNodeWithText("Tag").performClick()
        compose.onNode(hasSetTextAction()).assertIsFocused().performTextInput("Travel")
        compose.onNode(hasSetTextAction()).performImeAction()
        compose.waitUntil(5000) { page.metadata.value?.tags == listOf("Travel") }
        compose.onNodeWithText("Travel").performClick()
        compose.onNodeWithText("Remove the tag Travel").performClick()
        compose.waitUntil(5000) { page.metadata.value?.tags?.isEmpty() == true }
        val labels = listOf(
            "Text", "Number", "Date", "Checkbox", "URL", "Select", "Multiselect", "Status", "Relation", "Project"
        )
        labels.forEachIndexed { index, label ->
            compose.onNodeWithContentDescription("Add a property").performScrollTo().performClick()
            compose.onNodeWithText(label, useUnmergedTree = true).performScrollTo().performClick()
            compose.waitUntil(5000) { page.metadata.value?.properties?.size == index + 1 }
        }
        compose.onNodeWithText("Tag").performScrollTo().assertIsDisplayed()
        val saved = runBlocking { page.reader.metadata(page.route.id) }
        assertEquals(labels.dropLast(1) + "project", saved?.properties?.map { it.name })
        assertEquals(12, syncs)
    }

    @Test
    fun invalidNumberRetainsDraftForRetryAndEmptyNumberClears() {
        open()
        compose.runOnIdle { model.addProperty("Pages", NotePropertyKind.NUMBER) }
        compose.waitUntil(5000) { page.metadata.value?.properties?.size == 1 }
        showMetadata()
        val field = compose.onNodeWithContentDescription("Pages")
        field.performClick().performTextReplacement("1d")
        field.performImeAction()
        compose.onNodeWithText("That is not a valid value for this property.").assertIsDisplayed()
        compose.onNodeWithText("OK").performClick()
        field.assertTextContains("1d").performClick().performTextReplacement("42")
        field.performImeAction()
        compose.waitUntil(5000) { page.metadata.value?.properties?.first()?.valueJson == "42" }
        field.performClick().performTextReplacement("")
        field.performImeAction()
        compose.waitUntil(5000) { page.metadata.value?.properties?.first()?.valueJson == "null" }
        assertEquals(3, syncs)
    }

    @Test
    fun accessibleMoveAndTakenNameProtectTheStoredOrder() {
        open()
        compose.runOnIdle {
            model.addProperty("First", NotePropertyKind.TEXT)
            model.addProperty("Next", NotePropertyKind.TEXT)
        }
        compose.waitUntil(5000) { page.metadata.value?.properties?.size == 2 }
        showMetadata()
        val label = compose.onNodeWithText("Next")
        val action = label.fetchSemanticsNode().config[SemanticsActions.CustomActions].single {
            it.label ==
                "Move Next up"
        }
        compose.runOnIdle { assertTrue(action.action()) }
        compose.waitUntil(5000) { page.metadata.value?.properties?.first()?.name == "Next" }
        label.performClick()
        compose.onNodeWithContentDescription("Property name").performTextReplacement("First")
        compose.onNodeWithText("Rename").performClick()
        compose.onNodeWithText("This note already has a property named First.").assertIsDisplayed()
        assertEquals(3, syncs)
    }

    @Test
    fun projectPickerKeepsCommasInsideANameAndRemovesTheSelection() {
        open()
        scratch.vault.tasks(scratch.secureStore).use {
            it.createProject(ProjectDraft("Planning, QA", null, "#3b82f6", null, null))
        }
        compose.runOnIdle { model.addProperty("", NotePropertyKind.PROJECT) }
        compose.waitUntil(5000) { page.metadata.value?.properties?.size == 1 }
        showMetadata()
        compose.waitUntil(5000) { model.projects.value.any { it.name == "Planning, QA" } }
        compose.onNodeWithContentDescription("Choose a project for project").performClick()
        compose.onNodeWithText("Planning, QA").performClick()
        compose.waitUntil(5000) { page.metadata.value?.properties?.single()?.valueJson == "[\"Planning, QA\"]" }
        compose.onNodeWithContentDescription("Remove Planning, QA from project").performClick()
        compose.waitUntil(5000) { page.metadata.value?.properties?.single()?.valueJson == "[]" }
        assertEquals(3, syncs)
    }

    @Test
    fun inheritedFieldsCollapseAndAreNeverDuplicatedInProperties() {
        open()
        val property = NoteProperty("Priority", "false", "checkbox", null, null)
        val field = TagField(property, true, null, false)
        val group = TagFieldGroup("parent", "blue", null, "child", listOf(field))
        val data = requireNotNull(page.metadata.value).copy(
            tags = listOf("Child"),
            properties = listOf(property),
            tagFields = listOf(group)
        )
        compose.setContent { MemryTheme { NoteMetadataSection(model, data, VaultLinkIndex.EMPTY) } }
        compose.onNodeWithText("via #child").assertIsDisplayed()
        compose.onNodeWithText("Priority").assertIsDisplayed()
        compose.onNodeWithTag("note.tagFields.toggle").performClick()
        compose.onNodeWithText("Priority").assertDoesNotExist()
        compose.onNodeWithTag("note.properties.toggle").assertDoesNotExist()
    }
}
