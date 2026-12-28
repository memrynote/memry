package com.memrynote.app.app.links

import com.memrynote.app.app.shell.VaultTab
import com.memrynote.app.core.Log

sealed interface AppLinkRouteResult {
    data object Routed : AppLinkRouteResult

    data class Refused(val missing: LinkMissing) : AppLinkRouteResult

    data object Unwired : AppLinkRouteResult
}

data class AppLinkShell(
    val openVaultId: String,
    val isShown: (VaultTab) -> Boolean,
    val today: () -> String,
    val openTask: ((String) -> Unit)? = null,
    val openProject: ((String) -> Unit)? = null,
    val openNote: ((String) -> Unit)? = null,
    val openNotesRoot: (() -> Unit)? = null,
    val openJournalDay: ((String) -> Unit)? = null,
    val openInboxItem: ((String) -> Unit)? = null,
    val openInbox: (() -> Unit)? = null,
    val openCalendar: ((date: String?, event: String?) -> Unit)? = null,
    val openTasksCurrent: (() -> Unit)? = null,
    val openTasksTab: ((TasksTabName) -> Unit)? = null,
    val openTasksFilter: ((String) -> Unit)? = null,
    val openSearch: (() -> Unit)? = null,
    val openCapture: ((CaptureKindName?) -> Unit)? = null,
    val newTask: (() -> Unit)? = null,
    val newNote: (() -> Unit)? = null,
    val prepareForNavigation: (AppLink.Destination) -> Unit = {},
    val log: Log = Log.app
)

fun AppLink.route(shell: AppLinkShell): AppLinkRouteResult {
    val refusal = checkVaultMismatch(shell) ?: availabilityMissing(shell)
    return if (refusal != null) {
        AppLinkRouteResult.Refused(refusal)
    } else {
        val action = resolveAction(shell)
        if (action == null) {
            shell.log.notice("no page can open this yet")
            AppLinkRouteResult.Unwired
        } else {
            shell.prepareForNavigation(destination)
            action()
            AppLinkRouteResult.Routed
        }
    }
}

private fun AppLink.checkVaultMismatch(shell: AppLinkShell): LinkMissing? =
    if (vaultId != null && vaultId != shell.openVaultId) otherVaultMissing() else null

private fun AppLink.otherVaultMissing(): LinkMissing = when (val target = destination) {
    is AppLink.Destination.Task -> LinkMissing.OtherVault(ContinuationKind.TASK)

    is AppLink.Destination.Note -> LinkMissing.OtherVault(ContinuationKind.NOTE)

    is AppLink.Destination.JournalDay,
    AppLink.Destination.JournalToday -> LinkMissing.OtherVault(ContinuationKind.JOURNAL)

    is AppLink.Destination.Project -> LinkMissing.OtherVaultDestination(AppLinkMissingKind.PROJECT)

    is AppLink.Destination.InboxItem -> LinkMissing.OtherVaultDestination(AppLinkMissingKind.INBOX)

    is AppLink.Destination.Calendar ->
        if (target.event != null) {
            LinkMissing.OtherVaultDestination(AppLinkMissingKind.CALENDAR)
        } else {
            LinkMissing.OtherVaultDestination(AppLinkMissingKind.VAULT)
        }

    AppLink.Destination.Inbox,
    is AppLink.Destination.Tasks,
    AppLink.Destination.Notes,
    AppLink.Destination.Search,
    is AppLink.Destination.Capture,
    AppLink.Destination.NewTask,
    AppLink.Destination.NewNote -> LinkMissing.OtherVaultDestination(AppLinkMissingKind.VAULT)
}

private fun AppLink.requiredModuleTab(): VaultTab? = when (val target = destination) {
    is AppLink.Destination.Task,
    is AppLink.Destination.Project,
    is AppLink.Destination.Tasks,
    AppLink.Destination.NewTask -> VaultTab.TASKS

    is AppLink.Destination.JournalDay,
    AppLink.Destination.JournalToday -> VaultTab.JOURNAL

    is AppLink.Destination.InboxItem,
    AppLink.Destination.Inbox -> VaultTab.INBOX

    is AppLink.Destination.Calendar -> VaultTab.CALENDAR

    is AppLink.Destination.Capture -> target.kind?.tab

    is AppLink.Destination.Note,
    AppLink.Destination.Notes,
    AppLink.Destination.Search,
    AppLink.Destination.NewNote -> null
}

private fun AppLink.availabilityMissing(shell: AppLinkShell): LinkMissing? {
    val tab = requiredModuleTab()
    return when {
        tab != null && !shell.isShown(tab) -> LinkMissing.PageOff(tab)

        destination is AppLink.Destination.Capture && shell.openCapture == null ->
            LinkMissing.WriteUnavailable(AppLinkWriteKind.CAPTURE)

        destination == AppLink.Destination.NewNote && shell.newNote == null ->
            LinkMissing.WriteUnavailable(AppLinkWriteKind.NEW_NOTE)

        destination == AppLink.Destination.NewTask && shell.newTask == null ->
            LinkMissing.WriteUnavailable(AppLinkWriteKind.NEW_TASK)

        else -> null
    }
}

private fun AppLink.resolveAction(shell: AppLinkShell): (() -> Unit)? = when (val target = destination) {
    is AppLink.Destination.Item -> resolveItemAction(target, shell)
    is AppLink.Destination.Surface -> resolveSurfaceAction(target, shell)
}

private fun <T> bind(action: ((T) -> Unit)?, value: T): (() -> Unit)? = action?.let { fn -> { fn(value) } }

private fun resolveItemAction(target: AppLink.Destination.Item, shell: AppLinkShell): (() -> Unit)? = when (target) {
    is AppLink.Destination.Task -> bind(shell.openTask, target.id)
    is AppLink.Destination.Project -> bind(shell.openProject, target.id)
    is AppLink.Destination.Note -> bind(shell.openNote, target.id)
    is AppLink.Destination.JournalDay -> bind(shell.openJournalDay, target.date)
    AppLink.Destination.JournalToday -> shell.openJournalDay?.let { fn -> { fn(shell.today()) } }
    is AppLink.Destination.InboxItem -> bind(shell.openInboxItem, target.id)
    is AppLink.Destination.Calendar -> shell.openCalendar?.let { fn -> { fn(target.date, target.event) } }
}

private fun resolveSurfaceAction(target: AppLink.Destination.Surface, shell: AppLinkShell): (() -> Unit)? =
    when (target) {
        AppLink.Destination.Notes -> shell.openNotesRoot
        AppLink.Destination.Inbox -> shell.openInbox
        is AppLink.Destination.Tasks -> resolveTasksAction(target.target, shell)
        AppLink.Destination.Search -> shell.openSearch
        is AppLink.Destination.Capture -> bind(shell.openCapture, target.kind)
        AppLink.Destination.NewTask -> shell.newTask
        AppLink.Destination.NewNote -> shell.newNote
    }

private fun resolveTasksAction(target: TasksTarget, shell: AppLinkShell): (() -> Unit)? = when (target) {
    TasksTarget.Current -> shell.openTasksCurrent
    is TasksTarget.Tab -> shell.openTasksTab?.let { fn -> { fn(target.tab) } }
    is TasksTarget.Filter -> shell.openTasksFilter?.let { fn -> { fn(target.id) } }
}
