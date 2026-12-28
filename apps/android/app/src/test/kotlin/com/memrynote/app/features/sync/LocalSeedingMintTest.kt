package com.memrynote.app.features.sync

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.LogLevel
import com.memrynote.app.features.vaults.LocalVaultStore
import com.memrynote.app.seams.StoragePaths
import com.memrynote.app.testing.MainDispatcherRule
import com.memrynote.core.NoHandle
import com.memrynote.core.Vault
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class LocalSeedingMintTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    @Test
    fun seedsAttachedLocalVaultOnceAndSkipsOtherOrUnattachedVaults() = runTest(mainDispatcherRule.dispatcher) {
        val paths = StoragePaths(tempFolder.newFolder("prefs"))
        val prefs = DevicePrefs.create(
            paths = paths,
            scope = backgroundScope,
            ioDispatcher = mainDispatcherRule.dispatcher
        )
        prefs.loaded.await()
        val telemetry = startedTestTelemetry(backgroundScope, mainDispatcherRule.dispatcher)
        val local = LocalVaultStore(prefs = prefs, telemetry = telemetry)
        val localId = local.create()
        val expectedFiller = FakeVaultFilling()
        val inner =
            object : VaultFillerMinting {
                override suspend fun filler(vault: Vault, vaultId: String, vaultName: String): VaultFilling =
                    expectedFiller
            }
        val logs = mutableListOf<Pair<LogLevel, String>>()
        var seedCalls = 0
        val mint =
            LocalSeedingMint(
                inner = inner,
                local = local,
                prefs = prefs,
                executor = CoreExecutor(awaitDispatcher = mainDispatcherRule.dispatcher),
                seedUnsynced = {
                    seedCalls += 1
                    7UL
                },
                log = capturingLog(logs)
            )

        // Unattached local vault is not seeded.
        assertSame(expectedFiller, mint.filler(Vault(NoHandle), localId, "Android phone"))
        assertEquals(0, seedCalls)

        // Attach it, then open another vault: still not seeded.
        local.markAttached()
        assertSame(expectedFiller, mint.filler(Vault(NoHandle), "other-vault", "Work"))
        assertEquals(0, seedCalls)

        // Open the attached local vault: seeds once and persists localVault.seeded.
        assertSame(expectedFiller, mint.filler(Vault(NoHandle), localId, "Android phone"))
        advanceUntilIdle()
        assertEquals(1, seedCalls)
        assertEquals(true, prefs.get(DevicePrefs.Keys.localVaultSeeded))
        assertTrue(logs.contains(LogLevel.INFO to "queued the local vault for its first push [count=7]"))

        // Second open of the same vault skips seeding.
        assertSame(expectedFiller, mint.filler(Vault(NoHandle), localId, "Android phone"))
        assertEquals(1, seedCalls)
    }
}
