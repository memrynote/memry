package com.memrynote.app.app.shell

import androidx.compose.ui.input.key.Key
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ShellKeyCommandsTest {
    private val defaultLayout = VaultTabLayout.compact(emptyList()) { it != VaultTab.HOME }

    @Test
    fun dispatchesWiredShortcutsAndIgnoresUnwiredOrModalBlockedCommands() {
        var selected: VaultTab? = null
        var searchCount = 0
        var captureCount = 0
        var newNoteCount = 0
        var newTaskCount = 0
        var todayCount = 0

        val wiredHost =
            ShellKeyCommandHost(
                layout = defaultLayout,
                isModalPresenting = false,
                isShown = { it != VaultTab.HOME },
                selectTab = { selected = it },
                openSearch = { searchCount += 1 },
                openQuickCapture = { captureCount += 1 },
                newNote = { newNoteCount += 1 },
                newTask = { newTaskCount += 1 },
                openTodayJournal = { todayCount += 1 }
            )

        assertTrue(ShellKeyCommands.dispatch(Key.K, shift = false, alt = false, host = wiredHost))
        assertEquals(1, searchCount)

        assertTrue(ShellKeyCommands.dispatch(Key.Comma, shift = false, alt = false, host = wiredHost))
        assertEquals(VaultTab.MORE, selected)

        assertTrue(ShellKeyCommands.dispatch(Key.Two, shift = false, alt = false, host = wiredHost))
        assertEquals(VaultTab.TASKS, selected)

        assertTrue(ShellKeyCommands.dispatch(Key.Five, shift = false, alt = false, host = wiredHost))
        assertEquals(VaultTab.CALENDAR, selected)

        assertFalse(ShellKeyCommands.dispatch(Key.Six, shift = false, alt = false, host = wiredHost))

        assertTrue(ShellKeyCommands.dispatch(Key.N, shift = false, alt = false, host = wiredHost))
        assertEquals(1, newNoteCount)

        assertTrue(ShellKeyCommands.dispatch(Key.N, shift = true, alt = false, host = wiredHost))
        assertEquals(1, captureCount)

        assertTrue(ShellKeyCommands.dispatch(Key.N, shift = false, alt = true, host = wiredHost))
        assertEquals(1, newTaskCount)

        assertTrue(ShellKeyCommands.dispatch(Key.T, shift = false, alt = false, host = wiredHost))
        assertEquals(1, todayCount)

        // Modal open blocks all commands.
        val modalHost = wiredHost.copy(isModalPresenting = true)
        assertFalse(ShellKeyCommands.dispatch(Key.K, shift = false, alt = false, host = modalHost))
        assertEquals(1, searchCount)

        // Unwired handlers and hidden modules return false without throwing.
        val unwiredHost =
            wiredHost.copy(
                isShown = { it == VaultTab.NOTES },
                openSearch = null,
                openQuickCapture = null,
                newNote = null
            )
        assertFalse(ShellKeyCommands.dispatch(Key.K, shift = false, alt = false, host = unwiredHost))
        assertFalse(ShellKeyCommands.dispatch(Key.N, shift = false, alt = false, host = unwiredHost))
        assertFalse(ShellKeyCommands.dispatch(Key.N, shift = true, alt = false, host = unwiredHost))
        assertFalse(ShellKeyCommands.dispatch(Key.N, shift = false, alt = true, host = unwiredHost))
        assertFalse(ShellKeyCommands.dispatch(Key.T, shift = false, alt = false, host = unwiredHost))
    }
}
