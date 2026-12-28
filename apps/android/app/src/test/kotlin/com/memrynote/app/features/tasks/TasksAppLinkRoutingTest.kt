package com.memrynote.app.features.tasks

import com.memrynote.app.app.links.AppLink
import com.memrynote.app.app.links.AppLinkRouteResult
import com.memrynote.app.app.links.AppLinkShell
import com.memrynote.app.app.links.LinkMissing
import com.memrynote.app.app.links.TasksTabName
import com.memrynote.app.app.links.TasksTarget
import com.memrynote.app.app.links.route
import com.memrynote.app.app.shell.VaultTab
import com.memrynote.app.core.Log
import org.junit.Assert.assertEquals
import org.junit.Test

class TasksAppLinkRoutingTest {
    @Test
    fun taskTabProjectItemAndComposerLinksRouteWhenTasksEnabled() {
        val events = mutableListOf<String>()
        val shell =
            AppLinkShell(
                openVaultId = "v1",
                isShown = { true },
                today = { "2026-01-14" },
                openTask = { events.add("task:$it") },
                openProject = { events.add("project:$it") },
                openTasksCurrent = { events.add("tasks:current") },
                openTasksTab = { events.add("tasks:${it.id}") },
                openTasksFilter = { events.add("filter:$it") },
                newTask = { events.add("newTask") },
                log = Log.capturing { _, _ -> }
            )

        assertEquals(
            AppLinkRouteResult.Routed,
            AppLink(destination = AppLink.Destination.Tasks(TasksTarget.Current)).route(shell)
        )
        assertEquals(
            AppLinkRouteResult.Routed,
            AppLink(destination = AppLink.Destination.Tasks(TasksTarget.Tab(TasksTabName.TODAY))).route(shell)
        )
        assertEquals(
            AppLinkRouteResult.Routed,
            AppLink(destination = AppLink.Destination.Tasks(TasksTarget.Filter("f-1"))).route(shell)
        )
        assertEquals(AppLinkRouteResult.Routed, AppLink(destination = AppLink.Destination.Task("t-9")).route(shell))
        assertEquals(AppLinkRouteResult.Routed, AppLink(destination = AppLink.Destination.Project("p-2")).route(shell))
        assertEquals(AppLinkRouteResult.Routed, AppLink(destination = AppLink.Destination.NewTask).route(shell))

        assertEquals(
            listOf("tasks:current", "tasks:today", "filter:f-1", "task:t-9", "project:p-2", "newTask"),
            events
        )
    }

    @Test
    fun taskLinksRefuseWhenTasksTabIsTurnedOff() {
        val shell =
            AppLinkShell(
                openVaultId = "v1",
                isShown = { tab -> tab != VaultTab.TASKS },
                today = { "2026-01-14" },
                openTask = {},
                openProject = {},
                openTasksTab = {},
                newTask = {},
                log = Log.capturing { _, _ -> }
            )

        val destinations =
            listOf(
                AppLink.Destination.Task("t-1"),
                AppLink.Destination.Project("p-1"),
                AppLink.Destination.Tasks(TasksTarget.Tab(TasksTabName.TODAY)),
                AppLink.Destination.NewTask
            )
        for (destination in destinations) {
            val result = AppLink(destination = destination).route(shell)
            assertEquals(AppLinkRouteResult.Refused(LinkMissing.PageOff(VaultTab.TASKS)), result)
        }
    }
}
