package com.memrynote.app.features.onboarding

import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.core.ThisDevice
import com.memrynote.app.design.MemryTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class OnboardingScreensUiTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun welcomePagesAdvanceReturnWithBackAndShortcutToSignIn() {
        var trackedCount = 0
        var finishedCount = 0
        var signInCount = 0

        compose.setContent {
            MemryTheme {
                WelcomeScreen(
                    device = ThisDevice(isTablet = false),
                    onFinish = { finishedCount += 1 },
                    onSignIn = { signInCount += 1 },
                    onTracked = { trackedCount += 1 }
                )
            }
        }

        // Page 1 shows headline, Get started, Sign in shortcut, and no Back button.
        compose.onNodeWithText("Everything you think, in one quiet place.").assertIsDisplayed()
        compose.onNodeWithText("Get started").assertIsDisplayed()
        compose.onNodeWithText("Already have an account? Sign in").assertIsDisplayed()
        compose.onNodeWithTag("onboarding.welcome.back").assertDoesNotExist()
        assertEquals(1, trackedCount)

        // Sign-in shortcut invokes onSignIn.
        compose.onNodeWithTag("onboarding.welcome.signIn").performClick()
        assertEquals(1, signInCount)

        // Get started moves to page 2 with Back, three facts, Continue, and open source line.
        compose.onNodeWithTag("onboarding.welcome.primary").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("onboarding.welcome.back").assertIsDisplayed()
        compose.onNodeWithText("How Memry keeps it private").assertIsDisplayed()
        compose.onNodeWithText("Encrypted before it leaves", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Works with no signal", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Sync when you want it", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Memry is open source. Read the code any time.").assertIsDisplayed()
        compose.onNodeWithText("Continue").assertIsDisplayed()

        // Back returns to page 1.
        compose.onNodeWithTag("onboarding.welcome.back").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("onboarding.welcome.back").assertDoesNotExist()
        compose.onNodeWithText("Get started").assertIsDisplayed()

        // Advance again and tap Continue to finish.
        compose.onNodeWithTag("onboarding.welcome.primary").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("onboarding.welcome.primary").performClick()
        assertEquals(1, finishedCount)
        assertEquals(1, trackedCount)
    }

    @Test
    fun startChoiceDefaultsToLocalExposesRadioSemanticsAndUpdatesButtonLabel() {
        var localCount = 0
        var syncCount = 0

        compose.setContent {
            MemryTheme {
                StartChoiceScreen(
                    device = ThisDevice(isTablet = false),
                    onLocal = { localCount += 1 },
                    onSync = { syncCount += 1 }
                )
            }
        }

        val radioRole = SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.RadioButton)
        compose.onNodeWithTag("onboarding.choice.local").assert(radioRole).assertIsSelected()
        compose.onNodeWithTag("onboarding.choice.sync").assert(radioRole).assertIsNotSelected()
        compose.onNodeWithText("Start writing").assertIsDisplayed()

        // Commit default local choice.
        compose.onNodeWithTag("onboarding.choice.continue").performClick()
        assertEquals(1, localCount)
        assertEquals(0, syncCount)

        // Select sync card: selection flips and button label changes to Continue.
        compose.onNodeWithTag("onboarding.choice.sync").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("onboarding.choice.sync").assertIsSelected()
        compose.onNodeWithTag("onboarding.choice.local").assertIsNotSelected()
        compose.onNodeWithText("Continue").assertIsDisplayed()

        compose.onNodeWithTag("onboarding.choice.continue").performClick()
        assertEquals(1, syncCount)
    }
}
