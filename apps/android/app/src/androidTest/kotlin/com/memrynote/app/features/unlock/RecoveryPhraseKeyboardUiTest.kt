package com.memrynote.app.features.unlock

import android.view.WindowInsets
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.AndroidComposeTestRule
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.design.MemryTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

internal fun AndroidComposeTestRule<*, ComponentActivity>.waitForPhraseKeyboardDismissal() {
    val window = activity.window
    runOnUiThread { window.insetsController?.hide(WindowInsets.Type.ime()) }
    waitUntil {
        runOnUiThread { window.decorView.rootWindowInsets?.isVisible(WindowInsets.Type.ime()) == false }
    }
    waitForIdle()
}

@RunWith(AndroidJUnit4::class)
class RecoveryPhraseKeyboardUiTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private fun isFlagSecureSet(): Boolean {
        var set = false
        compose.runOnIdle {
            set =
                (compose.activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0
        }
        return set
    }

    @Test
    fun phraseCounterAndUnknownWordReviewSemanticsRenderCorrectly() {
        var phrase by mutableStateOf("")
        var highlightedWord by mutableStateOf<Int?>(null)
        compose.setContent {
            MemryTheme {
                val words = phrase.split(Regex("\\s+")).filter(String::isNotEmpty)
                RecoveryPhraseScreen(
                    phrase = phrase,
                    typedWords = words,
                    typedWordCount = words.size,
                    isWorking = false,
                    canSubmit = words.isNotEmpty(),
                    error = null,
                    visibleCode = null,
                    highlightedWord = highlightedWord,
                    onPhraseChange = { phrase = it },
                    onSubmit = { highlightedWord = 1 }
                )
            }
        }

        val field = compose.onNodeWithTag("unlock.phrase.field")
        field.performTextInput("abandon blorp about")
        field.performImeAction()
        compose.waitForPhraseKeyboardDismissal()
        compose.onNodeWithTag("unlock.phrase.counter")
            .performScrollTo()
            .assertIsDisplayed()
            .assertContentDescriptionEquals("3 of 24 words entered")
        compose.onNodeWithTag("unlock.phrase.word.2")
            .performScrollTo()
            .assertIsDisplayed()
            .assertContentDescriptionEquals("Word 2, blorp, not in the word list")
    }

    @Test
    fun flagSecureIsSetOnEverySensitiveScreenAndClearedAfterLeaving() {
        var screen by mutableStateOf("none")
        compose.setContent {
            MemryTheme {
                SensitiveScreenSwitch(screen)
            }
        }

        assertFalse("FLAG_SECURE should start cleared", isFlagSecureSet())

        for (target in listOf("phrase-unlock", "setup-phrase", "setup-confirm", "qr-link")) {
            compose.runOnIdle { screen = target }
            compose.waitForIdle()
            assertTrue("FLAG_SECURE must be set on $target", isFlagSecureSet())

            compose.runOnIdle { screen = "none" }
            compose.waitForIdle()
            assertFalse("FLAG_SECURE must be cleared after leaving $target", isFlagSecureSet())
        }
    }

    @androidx.compose.runtime.Composable
    private fun SensitiveScreenSwitch(screen: String) {
        when (screen) {
            "phrase-unlock" ->
                RecoveryPhraseScreen(
                    phrase = "",
                    typedWords = emptyList(),
                    typedWordCount = 0,
                    isWorking = false,
                    canSubmit = false,
                    error = null,
                    visibleCode = null,
                    highlightedWord = null,
                    onPhraseChange = {},
                    onSubmit = {}
                )

            "setup-phrase" -> PhraseScreen(words = (1..24).map { "word$it" }, onWrittenDown = {})

            "setup-confirm" ->
                ConfirmWordsScreen(
                    confirmationIndices = listOf(0, 8, 16),
                    answers = emptyMap(),
                    canFinish = false,
                    isWordCorrect = { _, _ -> false },
                    onAnswerChange = { _, _ -> },
                    onFinish = {},
                    onShowPhraseAgain = {}
                )

            "qr-link" ->
                QrLinkScreen(
                    phase = LinkPhase.IDLE,
                    sasCode = null,
                    minutesRemaining = null,
                    typedPayload = "",
                    isWorking = false,
                    canSubmitTypedPayload = false,
                    error = null,
                    visibleCode = null,
                    surfaceRequest = null,
                    interruption = null,
                    onTypedPayloadChange = {},
                    onScanCamera = {},
                    onStopScanning = {},
                    onSubmitTyped = {},
                    onPasteAndSubmit = {},
                    onStopConfirming = {},
                    onStartAgain = {},
                    onUsePhrase = {}
                )
        }
    }

    /**
     * Port of `apps/ios/MemryUITests/RecoveryPhraseUITests.swift:18-48`:
     * with the software keyboard up on the recovery phrase screen, Unlock
     * stays reachable and tappable.
     */
    @Test
    fun unlockButtonStaysTappableWithTheKeyboardUp() {
        var phrase by mutableStateOf("")
        var submitCount = 0

        compose.setContent {
            MemryTheme {
                val words = phrase.split(Regex("\\s+")).filter(String::isNotEmpty)
                RecoveryPhraseScreen(
                    phrase = phrase,
                    typedWords = words,
                    typedWordCount = words.size,
                    isWorking = false,
                    canSubmit = words.isNotEmpty(),
                    error = null,
                    visibleCode = null,
                    highlightedWord = null,
                    onPhraseChange = { phrase = it },
                    onSubmit = { submitCount += 1 }
                )
            }
        }

        compose.onNodeWithTag("unlock.phrase.field")
            .assertIsDisplayed()
            .performClick()
            .performTextInput("abandon ability able")
        compose.waitForIdle()

        compose.onNodeWithTag("unlock.phrase.submit")
            .performScrollTo()
            .assertIsDisplayed()
            .performClick()
        assertEquals(1, submitCount)
    }
}
