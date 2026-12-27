package com.memrynote.app.features.sync

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.height
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.MemryTheme
import com.memrynote.core.AttachmentRefusal
import com.memrynote.core.SyncPhase
import com.memrynote.core.SyncProgress
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class VaultFillViewUiTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun firstSyncStripShowsPhaseCountsDeterminateBarAndKeepsHeightWhenQuiet() {
        var strip by mutableStateOf<SyncProgress?>(SyncProgress(SyncPhase.RECORDS, 12UL, 40UL))
        var quiet by mutableStateOf(false)
        var contentClicks = 0

        compose.setContent {
            MemryTheme {
                VaultFillLayout(strip = strip, isQuiet = quiet, banner = FillBanner.None, onRetry = {}) {
                    Box(Modifier.fillMaxSize().testTag("test.vaultContent").clickable { contentClicks += 1 }) {
                        Text("Notes content")
                    }
                }
            }
        }

        // Content is immediately usable alongside the strip.
        compose.onNodeWithText("Notes content").assertIsDisplayed()
        compose.onNodeWithTag("test.vaultContent").performClick()
        assertEquals(1, contentClicks)

        // Determinate strip shows phase, counts, bar, and merged TalkBack semantics without liveRegion.
        val stripNode = compose.onNodeWithTag("sync.firstSyncStrip")
        stripNode.assertIsDisplayed()
        stripNode.assert(
            SemanticsMatcher.expectValue(SemanticsProperties.ContentDescription, listOf("Downloading notes · 12 of 40"))
        )
        stripNode.assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "30%"))
        stripNode.assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.LiveRegion))
        compose.onNodeWithTag("sync.firstSyncStrip.bar", useUnmergedTree = true).assertIsDisplayed()
        val heightBeforeQuiet = stripNode.getUnclippedBoundsInRoot().height

        // Switching to stalled "Still working" updates TalkBack text without changing strip height.
        compose.runOnIdle { quiet = true }
        compose.waitForIdle()
        stripNode.assert(
            SemanticsMatcher.expectValue(SemanticsProperties.ContentDescription, listOf("Still working · 12 of 40"))
        )
        assertEquals(heightBeforeQuiet.value, stripNode.getUnclippedBoundsInRoot().height.value, 0.5f)

        // Indeterminate bodies phase omits the determinate bar.
        compose.runOnIdle {
            quiet = false
            strip = SyncProgress(SyncPhase.BODIES, 5UL, null)
        }
        compose.waitForIdle()
        stripNode.assert(
            SemanticsMatcher.expectValue(SemanticsProperties.ContentDescription, listOf("Downloading note content · 5"))
        )
        compose.onNodeWithTag("sync.firstSyncStrip.bar", useUnmergedTree = true).assertDoesNotExist()
    }

    @Test
    fun failureNoticeShowsContinueOnlyForRetryRecourseAndKeepsContentUsable() {
        val retryError =
            UserFacingError(
                code = ErrorCode("transport.offline"),
                title = "You are offline.",
                guidance = "Try again when you are back online.",
                recourse = UserFacingError.Recourse.RETRY,
                isUserVisible = true
            )
        val nonRetryError =
            UserFacingError(
                code = ErrorCode("sync.vaultFull"),
                title = "This vault is full.",
                guidance = "Manage your plan on the web.",
                recourse = UserFacingError.Recourse.BLOCKED,
                isUserVisible = true
            )
        var banner by mutableStateOf<FillBanner>(FillBanner.Failure(retryError))
        var retries = 0
        var contentClicks = 0

        compose.setContent {
            MemryTheme {
                VaultFillLayout(
                    strip = null,
                    isQuiet = false,
                    banner = banner,
                    onRetry = { retries += 1 }
                ) {
                    Box(
                        modifier =
                            Modifier
                                .fillMaxSize()
                                .testTag("test.vaultContent")
                                .clickable { contentClicks += 1 }
                    ) {
                        Text("Arrived notes")
                    }
                }
            }
        }

        compose.onNodeWithTag("sync.failureNotice").assertIsDisplayed()
        compose.onNodeWithText("What has already arrived is below.").assertIsDisplayed()
        compose.onNodeWithTag("sync.failureNotice.continue").assertIsDisplayed().performClick()
        assertEquals(1, retries)

        compose.onNodeWithTag("test.vaultContent").performClick()
        assertEquals(1, contentClicks)

        compose.runOnIdle { banner = FillBanner.Failure(nonRetryError) }
        compose.waitForIdle()
        compose.onNodeWithTag("sync.failureNotice").assertIsDisplayed()
        compose.onNodeWithTag("sync.failureNotice.continue").assertDoesNotExist()
    }

    @Test
    fun attachmentRefusalDialogOffersFreeUpSpaceOnlyWhenStorageFull() {
        val storageFull =
            AttachmentRefusalAlert(
                vaultId = "v1",
                attachmentId = "att-1",
                noteId = "note-1",
                noteTitle = "Trip",
                refusal = AttachmentRefusal.STORAGE_FULL,
                status = 413u
            )
        val tooLarge =
            storageFull.copy(
                attachmentId = "att-2",
                refusal = AttachmentRefusal.TOO_LARGE
            )
        var alert by mutableStateOf(storageFull)
        var openCount = 0
        var freeCount = 0
        var dismissCount = 0

        compose.setContent {
            MemryTheme {
                AttachmentRefusalDialog(
                    alert = alert,
                    deviceNoun = "phone",
                    onOpenNote = { openCount += 1 },
                    onFreeUpSpace = { freeCount += 1 },
                    onDismiss = { dismissCount += 1 }
                )
            }
        }

        compose.onNodeWithTag("sync.refusalDialog").assertIsDisplayed()
        compose.onNodeWithText("A file in “Trip” could not sync").assertIsDisplayed()
        compose.onNodeWithTag("sync.refusalDialog.openNote").performClick()
        compose.onNodeWithTag("sync.refusalDialog.freeUpSpace").assertIsDisplayed().performClick()
        compose.onNodeWithTag("sync.refusalDialog.dismiss").performClick()
        assertEquals(1, openCount)
        assertEquals(1, freeCount)
        assertEquals(1, dismissCount)

        compose.runOnIdle { alert = tooLarge }
        compose.waitForIdle()
        compose.onNodeWithTag("sync.refusalDialog.freeUpSpace").assertDoesNotExist()
        compose.onNodeWithTag("sync.refusalDialog.openNote").assertIsDisplayed()
    }
}
