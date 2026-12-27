package com.memrynote.app.features.auth

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.design.MemryTheme
import com.memrynote.core.AuthState
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class SignInScreenTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun rendersEmailCodeReconnectAndProgressStatesWithExpectedFocus() {
        var authState by mutableStateOf<AuthState>(AuthState.SignedOut)
        var isReconnecting by mutableStateOf(false)
        var runningAction by mutableStateOf<SignInAction?>(null)
        var lastAction by mutableStateOf<SignInAction?>(null)

        compose.setContent {
            MemryTheme {
                SignInScreen(
                    step = SignInStep.of(authState, deviceNoun = "device"),
                    email = "user@example.com",
                    code = "123456",
                    runningAction = runningAction,
                    error = null,
                    visibleCode = null,
                    isReconnecting = isReconnecting,
                    deviceNoun = "device",
                    isEnabled = { runningAction == null },
                    onEmail = {},
                    onCode = {},
                    onAction = { lastAction = it }
                )
            }
        }

        compose.onNodeWithText("Sign in to Memry").assertIsDisplayed()
        compose.onNodeWithTag("auth.emailField").assertIsDisplayed().assertIsNotFocused()
        compose.onNodeWithText("Send code").assertIsDisplayed()
        compose.onNodeWithText("Continue with Google").assertIsDisplayed()

        compose.runOnIdle {
            authState = AuthState.AwaitingOtp("user@example.com")
            isReconnecting = true
        }
        compose.waitForIdle()
        compose.onNodeWithText("Enter your code").assertIsDisplayed()
        compose.onNodeWithTag("auth.codeField").assertIsDisplayed().assertIsFocused()
        compose.onNodeWithText("Verify").assertIsDisplayed()
        compose.onNodeWithText("Send a new code").assertIsDisplayed()
        compose.onNodeWithTag("auth.back").assertIsDisplayed().performClick()
        assertEquals(SignInAction.CANCEL_RECONNECT, lastAction)

        compose.runOnIdle { runningAction = SignInAction.SEND_CODE }
        compose.waitForIdle()
        compose.onNodeWithText("Sending your code").assertIsDisplayed()
    }

    @Test
    fun rendersRemainingAuthStatesWithExpectedCopyAndActions() {
        var authState by mutableStateOf<AuthState>(AuthState.SessionExpired)

        compose.setContent {
            MemryTheme {
                SignInScreen(
                    step = SignInStep.of(authState, deviceNoun = "device"),
                    email = "user@example.com",
                    code = "",
                    runningAction = null,
                    error = null,
                    visibleCode = null,
                    isReconnecting = false,
                    deviceNoun = "device",
                    isEnabled = { true },
                    onEmail = {},
                    onCode = {},
                    onAction = {}
                )
            }
        }

        val assertions =
            listOf(
                AuthState.SessionExpired to listOf("Your session has expired", "Send code", "Continue with Google"),
                AuthState.AwaitingProviderToken("google") to listOf("Waiting for Google", "Use an email code instead"),
                AuthState.SetupPending to listOf("Setting up this device", "Finish setup"),
                AuthState.SetupExpired to listOf("That sign-in took a little too long", "Continue"),
                AuthState.Registered to listOf("You are signed in"),
                AuthState.Refreshing to listOf("Reconnecting"),
                AuthState.Revoked to listOf("This device's access was revoked", "Sign in again")
            )

        for ((state, expectedTexts) in assertions) {
            compose.runOnIdle { authState = state }
            compose.waitForIdle()
            for (text in expectedTexts) {
                compose.onNodeWithText(text).assertIsDisplayed()
            }
        }
    }

    @Test
    fun pastingCodeSentenceAndPressingVerifyPassesDigitsToStore() {
        var typedCode by mutableStateOf("")
        var verifiedDigits: String? = null

        compose.setContent {
            MemryTheme {
                SignInScreen(
                    step = SignInStep.of(AuthState.AwaitingOtp("user@example.com"), deviceNoun = "device"),
                    email = "user@example.com",
                    code = typedCode,
                    runningAction = null,
                    error = null,
                    visibleCode = null,
                    isReconnecting = false,
                    deviceNoun = "device",
                    isEnabled = { typedCode.trim().isNotEmpty() },
                    onEmail = {},
                    onCode = { typedCode = it },
                    onAction = { action ->
                        if (action == SignInAction.VERIFY) {
                            verifiedDigits = typedCode.filter(Char::isDigit)
                        }
                    }
                )
            }
        }

        compose.onNodeWithTag("auth.codeField").performTextInput("your code is 123456")
        compose.waitForIdle()
        assertEquals("your code is 123456", typedCode)
        compose.onNodeWithText("Verify").performScrollTo().performClick()
        compose.waitForIdle()
        assertEquals("123456", verifiedDigits)
    }
}
