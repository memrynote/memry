package com.memrynote.app.features.unlock

import androidx.activity.ComponentActivity
import androidx.camera.core.SurfaceRequest
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.Density
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.core.AndroidErrorStrings
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ThisDevice
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.seams.CameraInterruption
import com.memrynote.app.seams.QrScanner
import com.memrynote.app.testing.MemorySecureStore
import com.memrynote.core.CaptureException
import com.memrynote.core.CapturePermission
import com.memrynote.core.DeviceLinkInterface
import com.memrynote.core.LinkingPoll
import com.memrynote.core.LinkingScan
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class UnlockScreensUiTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private class DummyScanner : QrScanner {
        override val surfaceRequest: StateFlow<SurfaceRequest?> = MutableStateFlow<SurfaceRequest?>(null).asStateFlow()
        override val interruption: StateFlow<CameraInterruption?> =
            MutableStateFlow<CameraInterruption?>(null).asStateFlow()

        override suspend fun permission(): CapturePermission = CapturePermission.GRANTED

        override suspend fun requestPermission(): CapturePermission = CapturePermission.GRANTED

        override suspend fun scan(): String = "payload"

        override fun cancel() = Unit
    }

    private class DummyLink : DeviceLinkInterface {
        override suspend fun scan(qrPayload: String): LinkingScan = LinkingScan("s", "246801", 4_102_444_800L)

        override suspend fun pollOnce(): LinkingPoll = LinkingPoll.AwaitingApproval

        override fun cancel() = Unit

        override fun isPending(): Boolean = false
    }

    private class MemoryConfirmationStorage : KeyConfirmationStorage {
        override var isConfirmed: Boolean = false
        override var confirmedVerifier: String? = null
        override var confirmedAccountEmail: String? = null
    }

    @Test
    fun chooserRoutesToScanAndPhraseWithBackAndNotNowAndSkipsChooserWithoutLink() {
        val context = compose.activity
        val strings = AndroidErrorStrings(context)
        val device = ThisDevice(context)
        val mapping = ErrorMapping(strings, device)
        val executor = CoreExecutor(threadName = "ui-test-chooser")
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val confirmation = AccountKeyConfirmationStore(MemoryConfirmationStorage())
        val phraseStore =
            RecoveryPhraseStore(
                executor = executor,
                source = { AccountKeyMaterial(ByteArray(16), "v") },
                secureStore = MemorySecureStore(),
                keyConfirmation = confirmation,
                mapping = mapping,
                scope = scope
            )
        val linkStore =
            DeviceLinkingStore(
                link = DummyLink(),
                capture = DummyScanner(),
                secureStore = MemorySecureStore(),
                keyConfirmation = confirmation,
                executor = executor,
                mapping = mapping,
                scope = scope
            )
        var dismissed = 0

        try {
            compose.setContent {
                MemryTheme {
                    UnlockRouteScreen(
                        phrase = phraseStore,
                        link = linkStore,
                        deviceNoun = device.noun,
                        onDismiss = { dismissed += 1 }
                    )
                }
            }

            compose.onNodeWithTag("unlock.chooser").assertIsDisplayed()
            compose.onNodeWithTag("unlock.chooser.scan").assertIsDisplayed().performClick()
            compose.waitForIdle()
            compose.onNodeWithTag("unlock.link").assertIsDisplayed()

            compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
            compose.waitForIdle()
            compose.onNodeWithTag("unlock.chooser").assertIsDisplayed()

            compose.onNodeWithTag("unlock.chooser.phrase").performScrollTo().performClick()
            compose.waitForIdle()
            compose.onNodeWithTag("unlock.phrase").assertIsDisplayed()
            compose.onNodeWithTag("unlock.phrase.backToLink").performScrollTo().performClick()
            compose.waitForIdle()
            compose.onNodeWithTag("unlock.chooser").assertIsDisplayed()

            compose.onNodeWithTag("unlock.notNow").performScrollTo().performClick()
            assertEquals(1, dismissed)
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun withoutDeviceLinkRouteOpensPhraseDirectlyWithNoBackButton() {
        val context = compose.activity
        val mapping = ErrorMapping(AndroidErrorStrings(context), ThisDevice(context))
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val phraseStore =
            RecoveryPhraseStore(
                executor = CoreExecutor(threadName = "ui-test-no-link"),
                source = { AccountKeyMaterial(ByteArray(16), "v") },
                secureStore = MemorySecureStore(),
                keyConfirmation = AccountKeyConfirmationStore(MemoryConfirmationStorage()),
                mapping = mapping,
                scope = scope
            )

        try {
            compose.setContent {
                MemryTheme {
                    UnlockRouteScreen(
                        phrase = phraseStore,
                        link = null,
                        deviceNoun = "phone",
                        onDismiss = null
                    )
                }
            }

            compose.onNodeWithTag("unlock.phrase").assertIsDisplayed()
            compose.onNodeWithTag("unlock.chooser").assertDoesNotExist()
            compose.onNodeWithTag("unlock.phrase.backToLink").assertDoesNotExist()
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun phraseCounterAndUnknownWordReviewSemanticsRenderCorrectly() {
        var phrase by mutableStateOf("abandon blorp about")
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
                    highlightedWord = 1,
                    deviceNoun = "phone",
                    onPhraseChange = { phrase = it },
                    onSubmit = {}
                )
            }
        }

        compose.onNodeWithTag("unlock.phrase.counter")
            .assertIsDisplayed()
            .assertContentDescriptionEquals("3 of 24 words entered")
        compose.onNodeWithTag("unlock.phrase.word.2")
            .assertIsDisplayed()
            .assertContentDescriptionEquals("Word 2, blorp, not in the word list")
    }

    @Test
    fun setupPhraseFitsTwoColumnsAtDefaultScaleAndScrollsAtFontScale2() {
        val words = (1..24).map { "word$it" }
        var fontScale by mutableStateOf(1f)

        compose.setContent {
            val base = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(base.density, fontScale = fontScale)) {
                MemryTheme {
                    PhraseScreen(
                        words = words,
                        deviceNoun = "phone",
                        onWrittenDown = {}
                    )
                }
            }
        }

        compose.onNodeWithTag("setup.phrase.columns").assertIsDisplayed()
        compose.onNodeWithText("word1").assertIsDisplayed()
        compose.onNodeWithText("word24").assertIsDisplayed()
        compose.onNodeWithTag("setup.phrase.writtenDown").assertIsDisplayed()

        // At 200% font scale, scrolling brings the primary action cleanly into view.
        compose.runOnIdle { fontScale = 2f }
        compose.waitForIdle()
        compose.onNodeWithTag("setup.phrase.writtenDown").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun confirmWordsEnablesFinishOnlyWhenAllThreeMatch() {
        val indices = listOf(1, 9, 20)
        val answers = mutableStateMapOf<Int, String>()
        val words = (1..24).map { "word$it" }
        var finished = 0

        compose.setContent {
            MemryTheme {
                val canFinish =
                    indices.all { idx ->
                        answers[idx].orEmpty().trim().lowercase() == words[idx]
                    }
                ConfirmWordsScreen(
                    confirmationIndices = indices,
                    answers = answers,
                    canFinish = canFinish,
                    isWordCorrect = { typed, idx -> typed.trim().lowercase() == words[idx] },
                    onAnswerChange = { idx, value -> answers[idx] = value },
                    onFinish = { finished += 1 },
                    onShowPhraseAgain = {}
                )
            }
        }

        compose.onNodeWithTag("setup.confirm.finish").assertIsNotEnabled()
        compose.onNodeWithTag("setup.confirm.field.2").performTextInput("WORD2")
        compose.onNodeWithTag("setup.confirm.field.10").performTextInput("word10")
        compose.onNodeWithTag("setup.confirm.finish").assertIsNotEnabled()
        compose.onNodeWithTag("setup.confirm.field.21").performTextInput("word21")
        compose.onNodeWithTag("setup.confirm.finish").assertIsEnabled().performClick()
        assertEquals(1, finished)
    }

    @Test
    fun qrLinkRendersIdleDeniedRestrictedInterruptionAndSasWindowLines() {
        val context = compose.activity
        val mapping = ErrorMapping(AndroidErrorStrings(context), ThisDevice(context))
        var phase by mutableStateOf(LinkPhase.IDLE)
        var error by mutableStateOf<com.memrynote.app.core.UserFacingError?>(null)
        var interruption by mutableStateOf<CameraInterruption?>(null)
        var minutes by mutableStateOf<Int?>(4)

        compose.setContent {
            MemryTheme {
                QrLinkScreen(
                    phase = phase,
                    sasCode = "246801",
                    minutesRemaining = minutes,
                    typedPayload = "",
                    isWorking = phase == LinkPhase.SCANNING || phase == LinkPhase.SUBMITTING,
                    canSubmitTypedPayload = false,
                    error = error,
                    visibleCode = null,
                    surfaceRequest = null,
                    interruption = interruption,
                    deviceNoun = "phone",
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

        compose.onNodeWithTag("unlock.link.scan").assertIsDisplayed()

        // Denied vs Restricted copy
        compose.runOnIdle { error = mapping.userFacing(CaptureException.NotPermitted()) }
        compose.waitForIdle()
        compose.onNodeWithText("Memry does not have camera access.").performScrollTo().assertIsDisplayed()

        compose.runOnIdle { error = mapping.userFacing(CaptureException.Restricted()) }
        compose.waitForIdle()
        compose.onNodeWithText("Camera access is blocked on this device.").performScrollTo().assertIsDisplayed()

        // Scanning interruption notice
        compose.runOnIdle {
            error = null
            phase = LinkPhase.SCANNING
            interruption = CameraInterruption.SHARED_SCREEN
        }
        compose.waitForIdle()
        compose.onNodeWithTag("unlock.link.scanningStatus").assertIsDisplayed()
        compose.onNodeWithTag("unlock.link.stopScanning").assertIsDisplayed()

        // SAS comparison, digit-by-digit label, and all three window lines
        compose.runOnIdle { phase = LinkPhase.CONFIRMING }
        compose.waitForIdle()
        compose.onNodeWithTag("unlock.sas.code")
            .assertIsDisplayed()
            .assertContentDescriptionEquals("Verification code 2, 4, 6, 8, 0, 1")
        compose.onNodeWithText("This code expires in about 4 minutes.").assertIsDisplayed()

        compose.runOnIdle { minutes = 1 }
        compose.waitForIdle()
        compose.onNodeWithText("This code expires in about a minute.").assertIsDisplayed()

        compose.runOnIdle { minutes = null }
        compose.waitForIdle()
        compose.onNodeWithText("This code is about to expire.").assertIsDisplayed()
    }

    @Test
    fun encryptionGateNoticeRendersPendingStatesAndFiresAction() {
        var gateActions = 0
        var state by mutableStateOf<EncryptionGateState>(EncryptionGateState.SetupNeeded("Pro"))
        compose.setContent {
            MemryTheme {
                EncryptionGateNotice(
                    state = state,
                    onAction = { gateActions += 1 }
                )
            }
        }
        compose.onNodeWithTag("encryptionGate.banner").assertIsDisplayed()
        compose.onNodeWithText("Recovery key setup needed").assertIsDisplayed()
        compose.onNodeWithTag("encryptionGate.banner.action").performClick()
        assertTrue(gateActions == 1)

        compose.runOnIdle { state = EncryptionGateState.UnlockNeeded }
        compose.waitForIdle()
        compose.onNodeWithText("Sync locked").assertIsDisplayed()
        compose.onNodeWithTag("encryptionGate.banner.action").performClick()
        assertTrue(gateActions == 2)
    }
}
