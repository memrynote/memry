package com.memrynote.app.device

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.seams.StoragePaths
import com.memrynote.app.seams.SystemFileAttributes
import com.memrynote.app.seams.VaultFiles
import com.memrynote.app.testing.ScratchDir
import java.io.File
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class VaultFilesDeviceTest {
    @get:Rule
    val scratch = ScratchDir()

    @Test
    fun realPathsSitUnderNoBackupFilesDirAndAvailableBytesIsPositive() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val realPaths = StoragePaths(context)
        val noBackupCanonical = context.noBackupFilesDir.canonicalFile.toPath()

        val expectedPaths =
            listOf(
                realPaths.root,
                realPaths.vaults,
                realPaths.secureStore,
                realPaths.telemetry,
                realPaths.dataStore("device-prefs.preferences_pb")
            )
        for (path in expectedPaths) {
            assertTrue(
                "expected ${path.path} under ${context.noBackupFilesDir.path}",
                path.canonicalFile.toPath().startsWith(noBackupCanonical)
            )
        }

        val attributes = SystemFileAttributes(context)
        // Scratch dir sits under cacheDir (credential-encrypted, outside noBackupFilesDir).
        val scratchFile = File(scratch.root, "probe.bin").apply { writeBytes(byteArrayOf(1)) }
        assertTrue(attributes.isCredentialProtected(scratchFile))
        assertFalse(attributes.isExcludedFromBackup(scratchFile))
        assertTrue(attributes.isCredentialProtected(realPaths.root))
        assertTrue(attributes.isExcludedFromBackup(realPaths.root))

        val scratchVaultFiles =
            VaultFiles(
                emitter = CoreEventEmitter { },
                paths = StoragePaths(scratch.root),
                attributes = attributes
            )
        assertTrue("expected availableBytes() > 0", scratchVaultFiles.availableBytes() > 0UL)
    }
}
