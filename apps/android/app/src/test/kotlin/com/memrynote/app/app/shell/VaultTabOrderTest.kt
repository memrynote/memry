package com.memrynote.app.app.shell

import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.Log
import com.memrynote.app.seams.StoragePaths
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class VaultTabOrderTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun persistsAndReloadsRailOrderAndFallsBackOnCorruptJson() = runTest {
        val paths = StoragePaths(tempFolder.newFolder("no_backup"))
        val prefs = DevicePrefs.create(paths, backgroundScope)
        prefs.loaded.await()

        val logs = ArrayList<String>()
        val log = Log.capturing { _, message -> logs.add(message) }
        val order = VaultTabOrder(prefs, log = log)
        assertTrue(order.saved.value.isEmpty())

        val next = listOf("home", "calendar", "tasks", "canvas", "journal", "inbox", "graph")
        order.update(next)
        assertEquals(next, order.saved.value)
        prefs.awaitPendingWrites()

        val reloaded = VaultTabOrder(prefs, log = log)
        assertEquals(next, reloaded.saved.value)

        prefs.set(DevicePrefs.Keys.shellRailOrder, "{not-an-array")
        prefs.awaitPendingWrites()
        reloaded.reload()
        assertTrue(reloaded.saved.value.isEmpty())
        assertTrue(logs.contains("the saved rail order could not be read"))
    }
}
