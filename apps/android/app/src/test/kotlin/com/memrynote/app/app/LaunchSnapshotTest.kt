package com.memrynote.app.app

import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.seams.StoragePaths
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
}
