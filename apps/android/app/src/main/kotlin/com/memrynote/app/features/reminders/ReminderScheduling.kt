@file:Suppress("MatchingDeclarationName")

package com.memrynote.app.features.reminders

import com.memrynote.app.app.VaultGraph
import com.memrynote.app.features.settings.AppFeature
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.core.AppPhase
import java.time.Instant
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

internal class TasksStoreReminderActionStore(private val store: TasksStore) : ReminderActionStore {
    override val vaultId: String
        get() = store.vaultId

    override fun now(): Instant = store.clock().toInstant()

    override suspend fun isReminderActionable(reminderId: String): Boolean? {
        val due = store.read { it.dueReminders(null) } ?: return null
        return due.any { it.reminder.id == reminderId && it.targetExists && !it.targetCompleted }
    }

    override suspend fun dismissReminder(reminderId: String): Boolean =
        store.run { it.dismissReminder(reminderId) } != null

    override suspend fun snoozeReminder(reminderId: String, untilIso: String): Boolean = store.run { tasks ->
        val current = tasks.dueReminders(null).firstOrNull { it.reminder.id == reminderId }
        if (current != null && current.reminder.snoozedUntil != untilIso) {
            tasks.snoozeReminder(reminderId, untilIso)
        }
    } != null
}

fun startReminderScheduling(graph: VaultGraph) {
    val scheduler = graph.reminderScheduler
    val inbox = graph.inboxNotifications
    val appScope = graph.app.scope

    graph.shell.onClose {
        appScope.launch {
            scheduler.clearAll(onlyThisVault = true)
            inbox.clearAll(onlyThisVault = true)
        }
    }

    graph.scope.launch {
        graph.app.coldNotificationActions.drainPendingForVault(
            vaultId = graph.vaultId,
            store = graph.reminderActionStore,
            scheduler = scheduler
        )
        scheduler.scheduleRefill()
    }
    observeSyncAndLifecycle(graph, scheduler)
    observeModuleToggles(graph, scheduler, inbox)
}

private fun observeSyncAndLifecycle(graph: VaultGraph, scheduler: ReminderScheduler) {
    graph.scope.launch {
        graph.app.lifecycle.phase.drop(1).collect { phase ->
            if (phase == AppPhase.FOREGROUND) {
                scheduler.refreshStatus()
                scheduler.scheduleRefill()
            }
        }
    }

    graph.tasksStore?.let { store ->
        graph.scope.launch {
            store.data
                .map { it.ordered }
                .distinctUntilChanged()
                .drop(1)
                .collect {
                    scheduler.scheduleRefill()
                }
        }
    }

    graph.scope.launch {
        var wasSyncing = graph.sync.isSyncing.value
        graph.sync.isSyncing.collect { syncing ->
            if (wasSyncing && !syncing) {
                scheduler.scheduleRefill()
            }
            wasSyncing = syncing
        }
    }

    graph.scope.launch {
        graph.syncPasses.drop(1).collect {
            scheduler.scheduleRefill()
        }
    }

    graph.scope.launch {
        graph.firstSyncLanded.drop(1).collect {
            scheduler.scheduleRefill()
        }
    }
}

private fun observeModuleToggles(graph: VaultGraph, scheduler: ReminderScheduler, inbox: InboxNotifications) {
    graph.scope.launch {
        var tasksWasOn = graph.app.localSettings.isOn(AppFeature.TASKS)
        var inboxWasOn = graph.app.localSettings.isOn(AppFeature.INBOX)
        var calendarWasOn = graph.app.localSettings.isOn(AppFeature.CALENDAR)
        graph.app.localSettings.enabledFeatures.drop(1).collect { enabled ->
            val tasksNow = AppFeature.TASKS in enabled
            val inboxNow = AppFeature.INBOX in enabled
            val calendarNow = AppFeature.CALENDAR in enabled
            if (tasksNow != tasksWasOn || calendarNow != calendarWasOn) {
                if (!tasksNow && !calendarNow) {
                    scheduler.clearAll()
                } else {
                    scheduler.scheduleRefill()
                }
            }
            if (inboxWasOn && !inboxNow) {
                inbox.clearAll()
            }
            tasksWasOn = tasksNow
            inboxWasOn = inboxNow
            calendarWasOn = calendarNow
        }
    }
}
