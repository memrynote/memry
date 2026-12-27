package com.memrynote.app.features.vaults

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.MemryTheme
import com.memrynote.core.BillingStatus
import com.memrynote.core.EncryptionKeyState
import com.memrynote.core.VaultSummary
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class VaultListScreenUiTest {
    @get:Rule
    val compose = createComposeRule()

    private val named = VaultSummary(id = "v1", name = "Work")
    private val unnamed = VaultSummary(id = "v2", name = null)
    private val blank = VaultSummary(id = "v3", name = "")
    private val sampleError =
        UserFacingError(
            code = ErrorCode("transport.failed"),
            title = "Memry could not reach the server.",
            guidance = "Try again, or wait for the next sync.",
            recourse = UserFacingError.Recourse.RETRY,
            isUserVisible = true
        )

    private fun initialState(phase: VaultSelectionPhase = VaultSelectionPhase.Loading) = VaultListUiState(
        phase = phase,
        isSwitchable = false,
        registryNotice = null,
        isRecheckingRegistry = false,
        removedVault = null,
        localPrompt = null,
        isMergingLocalVault = false,
        canAskAboutLocalVault = false
    )

    private fun testActions(onSelect: (VaultSummary) -> Unit = {}, onChooseAgain: () -> Unit = {}) = VaultListActions(
        onSelect = onSelect,
        onChooseAgain = onChooseAgain,
        onRecheckRegistry = {},
        onDismissRemovedVault = {},
        onMergeLocalVault = {},
        onKeepLocalVault = {},
        onAskAboutLocalVault = {},
        onDismissLocalPrompt = {},
        onSeePlans = {}
    )

    @Test
    fun rendersLoadingChoosingOfflineUnreadableAndEmptyPhases() {
        var selectedId: String? = null
        var chooseAgainCount = 0
        var uiState by mutableStateOf(initialState(VaultSelectionPhase.Loading))

        compose.setContent {
            MemryTheme {
                VaultListContent(
                    state = uiState,
                    actions = testActions(onSelect = { selectedId = it.id }, onChooseAgain = { chooseAgainCount += 1 }),
                    openVaultGraph = null,
                    deviceNoun = "device"
                )
            }
        }

        compose.onNodeWithText("Looking for your vaults").assertIsDisplayed()

        compose.runOnIdle {
            uiState = uiState.copy(phase = VaultSelectionPhase.Choosing(listOf(named, unnamed, blank)))
        }
        compose.waitForIdle()
        compose.onNodeWithText("Choose a vault").assertIsDisplayed()
        compose.onNodeWithText("Work").assertIsDisplayed()
        compose.onNodeWithText("Unnamed vault").assertIsDisplayed()
        compose.onNodeWithText("Vault with a blank name").assertIsDisplayed()
        compose.onNodeWithTag("vaults.choice.v2").performClick()
        assertEquals("v2", selectedId)

        compose.runOnIdle { uiState = uiState.copy(phase = VaultSelectionPhase.Offline) }
        compose.waitForIdle()
        compose.onNodeWithText("Connect to the internet to load your vaults").assertIsDisplayed()
        compose.onNodeWithTag("vaults.offline.retry").performClick()
        assertEquals(1, chooseAgainCount)

        compose.runOnIdle { uiState = uiState.copy(phase = VaultSelectionPhase.Unreadable(sampleError)) }
        compose.waitForIdle()
        compose.onNodeWithText("Your vaults could not be loaded").assertIsDisplayed()
        compose.onNodeWithTag("vaults.unreadable.error").assertIsDisplayed()

        compose.runOnIdle { uiState = uiState.copy(phase = VaultSelectionPhase.Empty) }
        compose.waitForIdle()
        compose.onNodeWithText("Your vault could not be opened").assertIsDisplayed()
    }

    @Test
    fun rendersOpeningFailedToOpenAndOpenedNoticePhases() {
        var uiState by mutableStateOf(initialState(VaultSelectionPhase.Opening(named)))

        compose.setContent {
            MemryTheme {
                VaultListContent(
                    state = uiState,
                    actions = testActions(),
                    openVaultGraph = null,
                    deviceNoun = "device"
                )
            }
        }

        compose.onNodeWithText("Opening Work").assertIsDisplayed()

        compose.runOnIdle {
            uiState = uiState.copy(phase = VaultSelectionPhase.FailedToOpen(named, sampleError), isSwitchable = true)
        }
        compose.waitForIdle()
        compose.onNodeWithText("Work could not be opened").assertIsDisplayed()
        compose.onNodeWithText("Choose another vault").assertIsDisplayed()

        compose.runOnIdle {
            uiState =
                uiState.copy(
                    phase = VaultSelectionPhase.Opened(named),
                    isSwitchable = true,
                    canAskAboutLocalVault = true
                )
        }
        compose.waitForIdle()
        compose.onNodeWithText("Work").assertIsDisplayed()
        compose.onNodeWithText("This vault is open on this device.").assertIsDisplayed()
        compose.onNodeWithTag("vaults.switchVault").assertIsDisplayed()
        compose.onNodeWithTag("vaults.askAboutLocalVault").assertIsDisplayed()
    }

    @Test
    fun localVaultPromptSheetShowsPlanCopyFailureAndTriggersChoices() {
        val local = VaultSummary(id = "local-1", name = "Android phone")
        val target = VaultSummary(id = "acct-1", name = "Work")
        val blockedError =
            UserFacingError(
                code = ErrorCode("vault.mergeBlocked"),
                title = "“Work” has changes that have not synced yet.",
                guidance = "Try again once it has finished syncing. Nothing was moved.",
                recourse = UserFacingError.Recourse.RETRY,
                isUserVisible = true
            )
        val billing =
            BillingStatus(
                "user@example.com",
                "plus",
                "active",
                "monthly",
                1000L,
                0L,
                100L,
                1L,
                30L,
                null,
                null,
                null,
                null,
                null,
                null,
                EncryptionKeyState.CONFIGURED
            )
        var mergeClicks = 0
        var keepClicks = 0
        var plansClicks = 0
        var dismissClicks = 0

        compose.setContent {
            MemryTheme {
                LocalVaultPromptSheet(
                    prompt = LocalVaultPrompt(local = local, target = target, failure = blockedError),
                    billing = billing,
                    isMerging = false,
                    deviceNoun = "device",
                    onMerge = { mergeClicks += 1 },
                    onKeep = { keepClicks += 1 },
                    onSeePlans = { plansClicks += 1 },
                    onDismiss = { dismissClicks += 1 }
                )
            }
        }

        compose.onNodeWithText("“Android phone” isn’t in your account").assertIsDisplayed()
        compose.onNodeWithText("Your Plus plan syncs 1 vault", substring = true).assertIsDisplayed()
        compose.onNodeWithTag("localVault.errorNotice").assertIsDisplayed()

        compose.onNodeWithTag("localVault.merge").performClick()
        compose.onNodeWithTag("localVault.keep").performClick()
        compose.onNodeWithTag("localVault.plans").performClick()
        compose.onNodeWithTag("localVault.notNow").performClick()

        assertEquals(1, mergeClicks)
        assertEquals(1, keepClicks)
        assertEquals(1, plansClicks)
        assertEquals(2, dismissClicks)
    }
}
