package com.memrynote.app.app.shell

import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.snapshots.SnapshotStateList
import com.memrynote.app.app.LaunchSnapshot
import com.memrynote.app.app.links.TasksTabName
import com.memrynote.app.app.pageViewed
import com.memrynote.app.core.Log
import com.memrynote.app.core.telemetry.Telemetry
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json

enum class ShellDestination {
    NOTE,
    TASK,
    PROJECT,
    JOURNAL_DAY,
    INBOX_ITEM
}

data class StackKey(val tab: VaultTab?, val depth: Int, val route: ShellRoute) {
    val contentKey: String
        get() = "${tab?.id ?: MODAL_PREFIX}/$depth/$route"

    companion object {
        private const val MODAL_PREFIX = "modal"
    }
}

@Suppress("LongParameterList", "TooManyFunctions")
class ShellNavigator(
    private val snapshot: LaunchSnapshot,
    private val contributions: ShellContributions,
    private val layout: StateFlow<VaultTabLayout>,
    private val isShown: (VaultTab) -> Boolean,
    private val telemetry: Telemetry,
    scope: CoroutineScope,
    private val routesJson: Json = ShellRoutes.json,
    private val log: Log = Log.app
) {
    private val stacks: Map<VaultTab, SnapshotStateList<StackKey>> =
        VaultTab.SHELL_PAGES.associateWith { tab ->
            mutableStateListOf<StackKey>().apply {
                addAll(restoreStack(tab))
            }
        }

    private val _modal = mutableStateListOf<StackKey>()
    val modal: List<StackKey>
        get() = _modal

    private val _selected: MutableStateFlow<VaultTab>
    val selected: StateFlow<VaultTab>

    private val _shown: MutableStateFlow<VaultTab>
    val shown: StateFlow<VaultTab>

    private val hiddenBarOwners = LinkedHashSet<Any>()
    private val _navigationBarHidden = MutableStateFlow(false)
    val navigationBarHidden: StateFlow<Boolean> = _navigationBarHidden.asStateFlow()

    private val openers = HashMap<ShellDestination, (String) -> Unit>()

    private val _requestedTasksTab = MutableStateFlow<TasksTabName?>(null)
    val requestedTasksTab: StateFlow<TasksTabName?> = _requestedTasksTab.asStateFlow()

    private val _requestedTasksFilterId = MutableStateFlow<String?>(null)
    val requestedTasksFilterId: StateFlow<String?> = _requestedTasksFilterId.asStateFlow()

    private val _taskComposerRequested = MutableStateFlow(false)
    val taskComposerRequested: StateFlow<Boolean> = _taskComposerRequested.asStateFlow()

    init {
        val restoredTab = restoreSelectedTab()
        _selected = MutableStateFlow(restoredTab)
        selected = _selected.asStateFlow()
        val initialShown = computeShown(restoredTab, layout.value)
        _shown = MutableStateFlow(initialShown)
        shown = _shown.asStateFlow()
        snapshot.setTab(restoredTab.id)
        pageViewed(restoredTab.telemetryPage, telemetry)
        updateNavigationBarHidden(initialShown)
        scope.launch {
            layout.collect { nextLayout ->
                val active = computeShown(_selected.value, nextLayout)
                _shown.value = active
                updateNavigationBarHidden(active)
            }
        }
    }

    fun stack(tab: VaultTab): List<StackKey> {
        require(tab != VaultTab.HOME) { "HOME is hidden and has no stack" }
        return stacks.getValue(tab)
    }

    fun select(tab: VaultTab) {
        if (tab == VaultTab.HOME) return
        val previous = _selected.value
        if (previous == tab) return
        if (tab != VaultTab.TASKS) {
            clearPendingTasksRequests()
        }
        _selected.value = tab
        val nextShown = computeShown(tab, layout.value)
        _shown.value = nextShown
        snapshot.setTab(tab.id)
        pageViewed(tab.telemetryPage, telemetry)
        updateNavigationBarHidden(nextShown)
    }

    fun tapBarTab(tab: VaultTab) {
        if (tab == VaultTab.HOME || tab == VaultTab.MORE) return
        if (shown.value == tab) {
            reset(tab, emptyList())
        } else {
            select(tab)
        }
    }

    fun push(route: ShellRoute) {
        if (_modal.isNotEmpty()) {
            _modal.add(StackKey(tab = null, depth = _modal.size, route = route))
        } else {
            val active = shown.value
            val activeStack = stacks.getValue(active)
            activeStack.add(StackKey(tab = active, depth = activeStack.size, route = route))
            persistStack(active)
        }
        updateNavigationBarHidden()
    }

    fun reset(tab: VaultTab, path: List<ShellRoute>) {
        if (tab == VaultTab.HOME) return
        val target = stacks.getValue(tab)
        val rootRoute = target.firstOrNull()?.route ?: contributions.initialStackFor(tab).first()
        val next = buildStackKeys(tab, listOf(rootRoute) + path)
        if (target.toList() == next) return
        target.clear()
        target.addAll(next)
        persistStack(tab)
        updateNavigationBarHidden()
    }

    fun replace(tab: VaultTab, stack: List<ShellRoute>) {
        if (tab == VaultTab.HOME) return
        val routes = stack.ifEmpty { contributions.initialStackFor(tab) }
        val next = buildStackKeys(tab, routes)
        val target = stacks.getValue(tab)
        if (target.toList() == next) return
        target.clear()
        target.addAll(next)
        persistStack(tab)
        updateNavigationBarHidden()
    }

    fun present(route: ShellRoute) {
        _modal.clear()
        _modal.add(StackKey(tab = null, depth = 0, route = route))
        updateNavigationBarHidden()
    }

    fun dismiss() {
        if (_modal.isEmpty()) return
        _modal.clear()
        updateNavigationBarHidden()
    }

    fun back(): Boolean {
        val active = shown.value
        val activeStack = stacks.getValue(active)
        return when {
            _modal.isNotEmpty() -> {
                _modal.removeAt(_modal.lastIndex)
                updateNavigationBarHidden()
                true
            }

            activeStack.size > 1 -> {
                activeStack.removeAt(activeStack.lastIndex)
                persistStack(active)
                updateNavigationBarHidden()
                true
            }

            active != VaultTab.NOTES -> {
                select(VaultTab.NOTES)
                true
            }

            else -> false
        }
    }

    fun register(destination: ShellDestination, open: (String) -> Unit) {
        openers[destination] = open
    }

    fun canOpen(destination: ShellDestination): Boolean = destination in openers

    fun openNote(id: String) = invokeOpener(ShellDestination.NOTE, id)

    fun openTask(id: String) = invokeOpener(ShellDestination.TASK, id)

    fun openProject(id: String) = invokeOpener(ShellDestination.PROJECT, id)

    fun openJournalDay(date: String) = invokeOpener(ShellDestination.JOURNAL_DAY, date)

    fun openInboxItem(id: String) = invokeOpener(ShellDestination.INBOX_ITEM, id)

    fun openNotesRoot() {
        dismiss()
        select(VaultTab.NOTES)
        reset(VaultTab.NOTES, emptyList())
    }

    fun openInbox() {
        dismiss()
        select(VaultTab.INBOX)
        reset(VaultTab.INBOX, emptyList())
    }

    fun openTasks() {
        dismiss()
        select(VaultTab.TASKS)
        reset(VaultTab.TASKS, emptyList())
    }

    fun openTasksTab(tab: TasksTabName) {
        dismiss()
        select(VaultTab.TASKS)
        reset(VaultTab.TASKS, emptyList())
        _requestedTasksFilterId.value = null
        _requestedTasksTab.value = tab
    }

    fun openTasksFilter(filterId: String) {
        dismiss()
        select(VaultTab.TASKS)
        reset(VaultTab.TASKS, emptyList())
        _requestedTasksTab.value = null
        _requestedTasksFilterId.value = filterId
    }

    fun requestNewTask() {
        dismiss()
        select(VaultTab.TASKS)
        reset(VaultTab.TASKS, emptyList())
        _taskComposerRequested.value = true
    }

    fun takeTasksTabRequest(): TasksTabName? {
        val current = _requestedTasksTab.value ?: return null
        _requestedTasksTab.value = null
        return current
    }

    fun takeTasksFilterRequest(): String? {
        val current = _requestedTasksFilterId.value ?: return null
        _requestedTasksFilterId.value = null
        return current
    }

    fun takeTaskComposerRequest(): Boolean {
        if (!_taskComposerRequested.value) return false
        _taskComposerRequested.value = false
        return true
    }

    fun hideNavigationBar(owner: Any, hidden: Boolean) {
        val changed =
            if (hidden) {
                hiddenBarOwners.add(owner)
            } else {
                hiddenBarOwners.remove(owner)
            }
        if (changed) {
            updateNavigationBarHidden()
        }
    }

    private fun invokeOpener(destination: ShellDestination, id: String) {
        val opener = openers[destination]
        if (opener == null) {
            log.notice("no page can open this yet")
            return
        }
        dismiss()
        opener(id)
    }

    private fun clearPendingTasksRequests() {
        _taskComposerRequested.value = false
        _requestedTasksTab.value = null
        _requestedTasksFilterId.value = null
    }

    private fun restoreSelectedTab(): VaultTab {
        val saved = VaultTab.fromId(snapshot.tab)
        return if (saved != null && saved != VaultTab.HOME && isShown(saved)) {
            saved
        } else {
            VaultTab.NOTES
        }
    }

    private fun restoreStack(tab: VaultTab): List<StackKey> {
        val saved = snapshot.stack(tab.id)
        val routes =
            if (saved == null) {
                contributions.initialStackFor(tab)
            } else {
                val decoded = ShellRoutes.decodeStack(saved, routesJson)
                if (decoded != null) {
                    decoded
                } else {
                    log.notice("a saved stack could not be read, so the page starts at its root")
                    contributions.initialStackFor(tab)
                }
            }
        return buildStackKeys(tab, routes)
    }

    private fun buildStackKeys(tab: VaultTab, routes: List<ShellRoute>): List<StackKey> =
        routes.mapIndexed { index, route -> StackKey(tab = tab, depth = index, route = route) }

    private fun persistStack(tab: VaultTab) {
        val routes = stacks.getValue(tab).map { it.route }
        snapshot.setStack(tab.id, ShellRoutes.encodeStack(routes, routesJson))
    }

    private fun computeShown(selected: VaultTab, currentLayout: VaultTabLayout): VaultTab =
        if (selected in currentLayout.bar) selected else currentLayout.menuContent(selected)

    private fun updateNavigationBarHidden(activeTab: VaultTab = computeShown(_selected.value, layout.value)) {
        val topHidesBar = stacks[activeTab]?.lastOrNull()?.route?.hidesNavigationBar == true
        _navigationBarHidden.value = _modal.isNotEmpty() || topHidesBar || hiddenBarOwners.isNotEmpty()
    }
}
