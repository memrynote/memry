package com.memrynote.app.app

import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.Log
import com.memrynote.app.seams.StoragePaths
import com.memrynote.core.SecureStore
import com.memrynote.core.SecureStoreException
import com.memrynote.core.SecureStoreKey
import com.memrynote.core.VaultSummary
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class LaunchSnapshotTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    private class StubSecureStore(var key: ByteArray? = byteArrayOf(1, 2, 3, 4), var shouldThrow: Boolean = false) :
        SecureStore {
        override fun get(key: SecureStoreKey): ByteArray? {
            if (shouldThrow) throw SecureStoreException.Locked()
            return this.key?.copyOf()
        }

        override fun set(key: SecureStoreKey, value: ByteArray) = Unit

        override fun delete(key: SecureStoreKey) = Unit

        override fun clear() = Unit
    }

    @Test
    fun scopesWritesToOpenVaultAndRestoresAcrossInstances() = runTest {
        val prefs = DevicePrefs.create(StoragePaths(tempFolder.newFolder("no_backup")), backgroundScope)
        prefs.loaded.await()

        val snapshot = LaunchSnapshot(prefs)
        // With no vault open, writes do nothing.
        snapshot.setTab("notes")
        snapshot.setStack("notes", "stack-1")
        snapshot.setScroll("notes.list", ScrollAnchor(3, 120))
        snapshot.flush()
        assertNull(snapshot.lastVault)
        assertNull(snapshot.tab)
        assertNull(prefs.get(DevicePrefs.Keys.launchSnapshot))

        // Open vault A and write tab, stack, and scroll.
        snapshot.vaultOpened("vault-a")
        snapshot.setTab("tasks")
        snapshot.setStack("tasks", "project:p1")
        snapshot.setScroll("tasks.list", ScrollAnchor(4, 200))

        // Tab and stack wrote through; scroll is held in memory until flush.
        val beforeFlush = LaunchSnapshot(prefs)
        beforeFlush.vaultOpened("vault-a")
        assertEquals("tasks", beforeFlush.tab)
        assertEquals("project:p1", beforeFlush.stack("tasks"))
        assertNull(beforeFlush.scroll("tasks.list"))

        snapshot.flush()
        val afterFlush = LaunchSnapshot(prefs)
        assertEquals("vault-a", afterFlush.lastVault)
        afterFlush.vaultOpened("vault-a")
        assertEquals(ScrollAnchor(4, 200), afterFlush.scroll("tasks.list"))

        // Second vault has separate state; pruning drops unkept vaults.
        afterFlush.vaultOpened("vault-b")
        afterFlush.setTab("journal")
        afterFlush.prune(keeping = setOf("vault-a"))
        assertNull(afterFlush.lastVault)

        afterFlush.vaultOpened("vault-a")
        assertEquals("tasks", afterFlush.tab)

        // Closing clears lastVault; clear() removes the key.
        afterFlush.vaultClosed()
        assertNull(afterFlush.lastVault)

        afterFlush.vaultOpened("vault-a")
        afterFlush.clear()
        assertNull(afterFlush.lastVault)
        assertNull(prefs.get(DevicePrefs.Keys.launchSnapshot))
    }

    @Test
    fun dropsNoteScrollKeysAt33rdEntry() = runTest {
        val prefs = DevicePrefs.create(StoragePaths(tempFolder.newFolder("no_backup")), backgroundScope)
        prefs.loaded.await()

        val snapshot = LaunchSnapshot(prefs)
        snapshot.vaultOpened("vault-a")
        snapshot.setScroll("tasks.list", ScrollAnchor(1, 10))
        for (i in 1 until LaunchSnapshot.SCROLL_LIMIT) {
            snapshot.setScroll("note.$i", ScrollAnchor(i, 50))
        }
        // 32 keys present (1 non-note + 31 note.*). Adding the 33rd drops prior note.* keys.
        snapshot.setScroll("note.32", ScrollAnchor(32, 90))
        snapshot.flush()

        val reloaded = LaunchSnapshot(prefs)
        reloaded.vaultOpened("vault-a")
        assertEquals(ScrollAnchor(1, 10), reloaded.scroll("tasks.list"))
        assertNull(reloaded.scroll("note.1"))
        assertNull(reloaded.scroll("note.31"))
        assertEquals(ScrollAnchor(32, 90), reloaded.scroll("note.32"))
    }

    @Test
    fun undecodableStoredStringStartsEmptyWithoutCrashing() = runTest {
        val prefs = DevicePrefs.create(StoragePaths(tempFolder.newFolder("no_backup")), backgroundScope)
        prefs.loaded.await()
        prefs.set(DevicePrefs.Keys.launchSnapshot, "{corrupt json")

        val snapshot = LaunchSnapshot(prefs)
        assertNull(snapshot.lastVault)
        snapshot.vaultOpened("vault-a")
        assertNull(snapshot.tab)
        assertFalse(prefs.get(DevicePrefs.Keys.launchSnapshot).orEmpty().contains("corrupt"))
        assertTrue(prefs.get(DevicePrefs.Keys.launchSnapshot).orEmpty().contains("vault-a"))
    }

    @Test
    fun highFrequencyScrollUpdatesMutateInPlaceNormalizeZeroAndPreserveDirtyGuards() = runTest {
        val prefs = DevicePrefs.create(StoragePaths(tempFolder.newFolder("no_backup")), backgroundScope)
        prefs.loaded.await()

        val snapshot = LaunchSnapshot(prefs)
        snapshot.vaultOpened("vault-a")
        val rawAfterOpen = prefs.get(DevicePrefs.Keys.launchSnapshot)

        // Setting zero/negative scroll when absent does not mark dirty or write on flush.
        snapshot.setScroll("notes", ScrollAnchor(0, 0))
        snapshot.setScroll("notes", ScrollAnchor(-1, 0))
        snapshot.flush()
        assertEquals(rawAfterOpen, prefs.get(DevicePrefs.Keys.launchSnapshot))

        // Rapid scroll updates across 32 keys keep exact final positions.
        for (frame in 1..200) {
            snapshot.setScroll("notes", ScrollAnchor(frame / 10, frame % 500))
        }
        assertEquals(ScrollAnchor(20, 200), snapshot.scroll("notes"))

        // Returning to (0, 0) removes the entry and marks dirty so flush persists removal.
        snapshot.flush()
        snapshot.setScroll("notes", ScrollAnchor(0, 0))
        assertNull(snapshot.scroll("notes"))
        snapshot.flush()

        val reloaded = LaunchSnapshot(prefs)
        reloaded.vaultOpened("vault-a")
        assertNull(reloaded.scroll("notes"))

        // Reload updates state when clean and no vault is open.
        val fresh = LaunchSnapshot(prefs)
        prefs.set(DevicePrefs.Keys.launchSnapshot, """{"lastVault":"vault-z","vaults":{}}""")
        fresh.reload()
        assertEquals("vault-z", fresh.lastVault)
    }

    @Test
    fun storesSealedNameAndVerifierWithoutPlaintextAndVerifiesOwnership() = runTest {
        val prefs = DevicePrefs.create(StoragePaths(tempFolder.newFolder("no_backup")), backgroundScope)
        prefs.loaded.await()
        val testLog = Log.capturing { _, _ -> }

        val snapshot = LaunchSnapshot(prefs, secureStoreLog = testLog)
        val summary =
            VaultSummary(
                id = "vault-a",
                name = "Top Secret Vault Name",
                encryptedName = "sealed-b64",
                nameNonce = "nonce-b64"
            )
        snapshot.vaultOpened(summary, verifier = "ver-vault-a")

        val raw = prefs.get(DevicePrefs.Keys.launchSnapshot).orEmpty()
        assertFalse(raw.contains("Top Secret Vault Name"))
        assertTrue(raw.contains("sealed-b64"))
        assertTrue(raw.contains("nonce-b64"))
        assertTrue(raw.contains("ver-vault-a"))

        val reloaded = LaunchSnapshot(prefs, secureStoreLog = testLog)
        val restored = reloaded.lastVaultSummary
        assertEquals("vault-a", restored?.id)
        assertNull(restored?.name)
        assertEquals("sealed-b64", restored?.encryptedName)

        val store = StubSecureStore()
        assertEquals(
            restored,
            reloaded.accountVault(store, deriveVerifier = { _, id -> "ver-$id" }, verifierMatches = { a, b -> a == b })
        )
        assertNull(
            reloaded.accountVault(store, deriveVerifier = { _, _ -> "other-ver" }, verifierMatches = { a, b -> a == b })
        )
        store.shouldThrow = true
        assertNull(
            reloaded.accountVault(store, deriveVerifier = { _, id -> "ver-$id" }, verifierMatches = { a, b -> a == b })
        )
    }

    @Test
    fun fallsBackToLegacySealedNameUpdatesRegisteredVerifierAndClearsOnClose() = runTest {
        val prefs = DevicePrefs.create(StoragePaths(tempFolder.newFolder("no_backup")), backgroundScope)
        prefs.loaded.await()
        prefs.set(
            DevicePrefs.Keys.launchSnapshot,
            """{"lastVault":"vault-legacy","lastVaultName":{"encryptedName":"enc","nameNonce":"n"},"vaults":{}}"""
        )

        val legacy = LaunchSnapshot(prefs)
        val store = StubSecureStore()
        assertEquals(
            "vault-legacy",
            legacy.accountVault(
                secureStore = store,
                decryptName = { _, s -> if (s.encryptedName == "enc") "Decrypted" else null }
            )?.id
        )

        legacy.vaultRegistered("other-id", "ignored")
        assertFalse(prefs.get(DevicePrefs.Keys.launchSnapshot).orEmpty().contains("ignored"))
        legacy.vaultRegistered("vault-legacy", "bound-ver")
        assertTrue(prefs.get(DevicePrefs.Keys.launchSnapshot).orEmpty().contains("bound-ver"))

        legacy.vaultClosed()
        assertNull(legacy.lastVaultSummary)
    }
}
