package com.memrynote.app.features.vaults

import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryEvent
import com.memrynote.app.core.telemetry.TelemetryQueueStorage
import com.memrynote.app.seams.FileAttributes
import com.memrynote.app.seams.StoragePaths
import com.memrynote.app.seams.VaultFiles
import com.memrynote.core.VaultSummary
import java.io.File
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class LocalVaultDecisionTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    private class MemoryQueue : TelemetryQueueStorage {
        override fun load(): List<TelemetryEvent> = emptyList()

        override fun save(events: List<TelemetryEvent>) = Unit
    }

    private class FakeFileAttributes : FileAttributes {
        override fun exists(file: File): Boolean = file.exists()

        override fun isDirectory(file: File): Boolean = file.isDirectory

        override fun createDirectory(file: File) {
            file.mkdirs()
        }

        override fun isCredentialProtected(file: File): Boolean = true

        override fun isExcludedFromBackup(file: File): Boolean = true

        override fun allocatableBytes(file: File): Long = 100_000_000L
    }

    @Test
    fun vaultAutoOpenSkipsWaitingLocalVaultInFavorOfSingleAccountVault() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val prefs = DevicePrefs.create(StoragePaths(tempFolder.newFolder("no_backup")), backgroundScope, dispatcher)
        prefs.loaded.await()
        val telemetry = Telemetry(store = MemoryQueue(), scope = backgroundScope, dispatcher = dispatcher)
        val local = LocalVaultStore(prefs = prefs, telemetry = telemetry)
        val localId = local.create()
        val localRow = requireNotNull(local.summary)
        val acct1 = VaultSummary(id = "acct-1", name = "Work")
        val acct2 = VaultSummary(id = "acct-2", name = "Personal")

        // Single vault opens automatically.
        assertEquals(acct1, VaultAutoOpen.pick(listOf(acct1), last = null, local = local))

        // Before limit refusal: last=local reopens local.
        assertEquals(localRow, VaultAutoOpen.pick(listOf(acct1, localRow), last = localId, local = local))
        assertNull(LocalVaultPrompt.of(opened = acct1, local = local))

        // After limit refusal (not kept local): last=local is skipped and single account vault opens.
        local.markRefusedByLimit()
        assertEquals(acct1, VaultAutoOpen.pick(listOf(acct1, localRow), last = localId, local = local))
        val prompt = LocalVaultPrompt.of(opened = acct1, local = local)
        assertNotNull(prompt)
        assertEquals(localId, prompt?.local?.id)
        assertEquals("acct-1", prompt?.target?.id)

        // Two account vaults + waiting local vault asks user to choose.
        assertNull(VaultAutoOpen.pick(listOf(acct1, acct2, localRow), last = localId, local = local))

        // Once user keeps local vault, it reopens normally when it is last and no prompt is shown.
        local.setKeptLocal(true)
        assertEquals(localRow, VaultAutoOpen.pick(listOf(acct1, localRow), last = localId, local = local))
        assertNull(LocalVaultPrompt.of(opened = acct1, local = local))
    }

    @Test
    fun localVaultMergeMovesDirectoryPreservingContentsAndRefusesWhenTargetHasPendingChanges() = runTest {
        val noBackup = tempFolder.newFolder("no_backup")
        val testLog = com.memrynote.app.core.Log.capturing { _, _ -> }
        val files =
            VaultFiles(
                emitter = CoreEventEmitter {},
                paths = StoragePaths(noBackup),
                attributes = FakeFileAttributes(),
                log = testLog
            )
        val localDir = files.prepareVault("local-1")
        File(localDir, "data.db").writeText("local-note-id-42:hello-local")
        val targetDir = files.prepareVault("acct-1")
        File(targetDir, "data.db").writeText("account-note-id-99:unsynced-account")
        val targetSummary = VaultSummary(id = "acct-1", name = "Work")

        // Pending changes in target block merge without moving anything.
        val blockedMerge = LocalVaultMerge(files = files, hasPending = { true }, log = testLog)
        try {
            blockedMerge.run(localId = "local-1", into = targetSummary, isOfflineCopy = { false })
            fail("expected LocalVaultMergeBlocked")
        } catch (blocked: LocalVaultMergeBlocked) {
            assertEquals("Work", blocked.targetName)
        }
        assertEquals("local-note-id-42:hello-local", File(localDir, "data.db").readText())
        assertEquals("account-note-id-99:unsynced-account", File(targetDir, "data.db").readText())

        // Once target has no pending changes, merge replaces target with local folder intact.
        val cleanMerge = LocalVaultMerge(files = files, hasPending = { false }, log = testLog)
        cleanMerge.run(localId = "local-1", into = targetSummary, isOfflineCopy = { false })

        assertFalse(localDir.exists())
        assertTrue(targetDir.exists())
        assertEquals("local-note-id-42:hello-local", File(targetDir, "data.db").readText())
        val leftoverReplaced = files.vaultsDirectory().listFiles()?.filter {
            it.name.startsWith(".replaced-")
        }.orEmpty()
        assertTrue(leftoverReplaced.isEmpty())
    }
}
