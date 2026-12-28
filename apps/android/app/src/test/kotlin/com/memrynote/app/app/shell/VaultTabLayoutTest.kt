package com.memrynote.app.app.shell

import com.memrynote.app.features.settings.AppFeature
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VaultTabLayoutTest {
    private val allShown: (VaultTab) -> Boolean = { it != VaultTab.HOME }

    @Test
    fun emptySavedOrderUsesNotesPlusThreeMobileDefaultsAndCalendarInMenu() {
        val layout = VaultTabLayout.compact(savedOrder = emptyList(), isShown = allShown)
        assertEquals(
            listOf(VaultTab.NOTES, VaultTab.TASKS, VaultTab.JOURNAL, VaultTab.INBOX),
            layout.bar
        )
        assertEquals(listOf(VaultTab.CALENDAR), layout.menu)
    }

    @Test
    fun desktopOrderPlacesSlotsAndSkipsUnknownOrHomeIds() {
        val saved = listOf("graph", "home", "calendar", "inbox", "canvas", "tasks", "journal")
        val layout = VaultTabLayout.compact(savedOrder = saved, isShown = allShown)
        assertEquals(
            listOf(VaultTab.NOTES, VaultTab.CALENDAR, VaultTab.INBOX, VaultTab.TASKS),
            layout.bar
        )
        assertEquals(listOf(VaultTab.JOURNAL), layout.menu)
    }

    @Test
    fun partialAndDuplicateOrderKeepsMissingPagesInDefaultRank() {
        val saved = listOf("journal", "journal", "inbox", "unknown", "notes")
        val layout = VaultTabLayout.compact(savedOrder = saved, isShown = allShown)
        assertEquals(
            listOf(VaultTab.NOTES, VaultTab.JOURNAL, VaultTab.INBOX, VaultTab.TASKS),
            layout.bar
        )
        assertEquals(listOf(VaultTab.CALENDAR), layout.menu)
    }

    @Test
    fun turningModulesOffReflowsBarAndNeverShowsHome() {
        val withoutJournal =
            VaultTabLayout.compact(savedOrder = emptyList()) { tab ->
                tab != VaultTab.HOME && tab != VaultTab.JOURNAL
            }
        assertEquals(
            listOf(VaultTab.NOTES, VaultTab.TASKS, VaultTab.INBOX, VaultTab.CALENDAR),
            withoutJournal.bar
        )
        assertTrue(withoutJournal.menu.isEmpty())

        val onlyTasks =
            VaultTabLayout.compact(savedOrder = emptyList()) { tab ->
                tab == VaultTab.NOTES || tab == VaultTab.TASKS || tab == VaultTab.MORE
            }
        assertEquals(listOf(VaultTab.NOTES, VaultTab.TASKS), onlyTasks.bar)
        assertTrue(onlyTasks.menu.isEmpty())

        assertFalse(VaultTab.HOME.isShown(AppFeature.entries.toSet()))
        assertFalse(VaultTab.HOME in withoutJournal.commandPages)
    }

    @Test
    fun reorderingPreservesHomeGraphAndUnknownDesktopRailIds() {
        val fromEmpty =
            VaultTabLayout.reordering(
                savedOrder = emptyList(),
                to = listOf(VaultTab.CALENDAR, VaultTab.TASKS, VaultTab.JOURNAL, VaultTab.INBOX)
            )
        assertEquals(listOf("home", "calendar", "tasks", "journal", "inbox", "graph"), fromEmpty)

        val withUnknown = listOf("graph", "canvas", "inbox", "home", "journal", "calendar", "tasks")
        val reordered =
            VaultTabLayout.reordering(
                savedOrder = withUnknown,
                to = listOf(VaultTab.TASKS, VaultTab.CALENDAR, VaultTab.INBOX, VaultTab.JOURNAL)
            )
        assertEquals(
            listOf("graph", "canvas", "tasks", "home", "calendar", "inbox", "journal"),
            reordered
        )
    }

    @Test
    fun barSelectionAndMenuContentRouteOverflowAndHiddenPagesToMore() {
        val layout = VaultTabLayout.compact(savedOrder = emptyList(), isShown = allShown)
        assertEquals(VaultTab.TASKS, layout.barSelection(VaultTab.TASKS))
        assertEquals(VaultTab.MORE, layout.menuContent(VaultTab.TASKS))

        assertEquals(VaultTab.MORE, layout.barSelection(VaultTab.CALENDAR))
        assertEquals(VaultTab.CALENDAR, layout.menuContent(VaultTab.CALENDAR))

        assertEquals(VaultTab.MORE, layout.barSelection(VaultTab.MORE))
        assertEquals(VaultTab.MORE, layout.menuContent(VaultTab.MORE))

        assertEquals(VaultTab.MORE, layout.barSelection(VaultTab.HOME))
        assertEquals(VaultTab.MORE, layout.menuContent(VaultTab.HOME))
    }
}
