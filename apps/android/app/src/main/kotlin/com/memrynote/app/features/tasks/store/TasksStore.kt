package com.memrynote.app.features.tasks.store

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import com.memrynote.app.R
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UiText
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.features.reminders.ReminderScheduler
import com.memrynote.app.seams.LocalNotificationCenter
import com.memrynote.core.ProjectItem
import com.memrynote.core.TaskChange
import com.memrynote.core.TaskItem
import com.memrynote.core.TasksInterface
import com.memrynote.core.TasksPageSnapshot
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch

@Suppress("LongParameterList", "TooManyFunctions")
class TasksStore(
    val core: TasksInterface,
    val parsing: TaskParsing = CoreTaskParsing,
    private val executor: CoreExecutor,
    private val sync: TasksSync?,
    private val storage: TasksViewStateStorage?,
    val vaultId: String,
    val scope: CoroutineScope,
    private val mapping: () -> ErrorMapping,
    internal val telemetry: TasksTelemetry? = null,
    internal val preferences: DataStore<Preferences>? = null,
    val notesReader: com.memrynote.app.features.notes.NotesReading? = null,
    val scheduler: ReminderScheduler? = null,
    val notificationCenter: LocalNotificationCenter? = null,
    initialViewState: TasksViewState? = null,
    initialRestoredState: Boolean = false,
    var clock: () -> ZonedDateTime = { ZonedDateTime.now() },
    private val log: Log = Log.core
) {
    internal val orders = MutableStateFlow(TaskListOrders())
    internal val reorderLock = kotlinx.coroutines.sync.Mutex()
    private val _data = MutableStateFlow(TasksData())
    val data: StateFlow<TasksData> = _data.asStateFlow()

    private val _view = MutableStateFlow(initialViewState ?: TasksViewState())
    val view: StateFlow<TasksViewState> = _view.asStateFlow()

    var restoredState: Boolean = initialRestoredState
        private set

    private var viewStateHydrated: Boolean = initialViewState != null

    private val _hasLoaded = MutableStateFlow(false)
    val hasLoaded: StateFlow<Boolean> = _hasLoaded.asStateFlow()

    private val _failure = MutableStateFlow<UserFacingError?>(null)
    val failure: StateFlow<UserFacingError?> = _failure.asStateFlow()

    private val _isLoading = MutableStateFlow(false)
    val isLoading: StateFlow<Boolean> = _isLoading.asStateFlow()

    private val _toast = MutableStateFlow<TasksToastKey?>(null)
    val toast: StateFlow<TasksToastKey?> = _toast.asStateFlow()

    private val _undoable = MutableStateFlow<TasksUndo?>(null)
    val undoable: StateFlow<TasksUndo?> = _undoable.asStateFlow()

    val prompt: MutableStateFlow<TasksPrompt?> = MutableStateFlow(null)

    /** 0 Sunday, 1 Monday (default). */
    val weekStartsOn: MutableStateFlow<Int> = MutableStateFlow(1)

    internal var activeSavedFilterId: String? = null

    private var lastQueriedDay: String? = null
    private var lastQueriedZone: ZoneId? = null
    private val loadLock = Any()
    private var activeLoadJob: Job? = null

    init {
        if (sync != null) {
            scope.launch {
                sync.passes.drop(1).collect {
                    refresh()
                }
            }
            scope.launch {
                sync.failures.collect { error ->
                    if (error.isUserVisible) {
                        _failure.value = error
                    }
                }
            }
        }
        scope.launch {
            weekStartsOn.drop(1).collect {
                if (_hasLoaded.value) {
                    queryOnly()
                }
            }
        }
    }

    fun launchAction(block: suspend TasksStore.() -> Unit): Job = scope.launch { block() }

    suspend fun loadIfNeeded() {
        if (_hasLoaded.value) return
        val existing = synchronized(loadLock) { activeLoadJob?.takeIf { it.isActive } }
        if (existing != null) {
            existing.join()
            if (_hasLoaded.value) return
        }
        load()
    }

    suspend fun load() {
        val job =
            synchronized(loadLock) {
                activeLoadJob?.takeIf { it.isActive }
                    ?: scope.launch { performLoad() }.also { activeLoadJob = it }
            }
        job.join()
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun performLoad() {
        _isLoading.value = true
        try {
            preferences?.let { prefs ->
                orders.value = TaskListOrders.read(prefs, vaultId)
            }
            if (!viewStateHydrated && storage != null) {
                viewStateHydrated = true
                storage.read(vaultId)?.let { saved ->
                    _view.value = saved
                    restoredState = true
                }
            }
            val now = clock()
            val query = TaskListRules.query(_view.value, now = now, weekStartsOn = weekStartsOn.value)
            var snapshot = executor.run { core.snapshot(query) }
            if (snapshot.projects.none { it.isInbox }) {
                snapshot = executor.run {
                    core.ensureInbox()
                    core.snapshot(query)
                }
            }
            applySnapshot(snapshot, now)
            _failure.value = null
            _hasLoaded.value = true
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Throwable) {
            report(error)
        } finally {
            _isLoading.value = false
        }
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun refresh() {
        val now = clock()
        val query = TaskListRules.query(_view.value, now = now, weekStartsOn = weekStartsOn.value)
        try {
            val snapshot = executor.run { core.snapshot(query) }
            applySnapshot(snapshot, now)
            _hasLoaded.value = true
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Throwable) {
            report(error)
        }
    }

    suspend fun refreshIfDayOrZoneChanged() {
        val now = clock()
        val currentDay = TaskDates.key(now)
        val currentZone = now.zone
        if (lastQueriedDay != currentDay || lastQueriedZone != currentZone) {
            refresh()
        }
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun queryOnly() {
        val now = clock()
        val query = TaskListRules.query(_view.value, now = now, weekStartsOn = weekStartsOn.value)
        try {
            val answer = executor.run { core.view(query) }
            lastQueriedDay = TaskDates.key(now)
            lastQueriedZone = now.zone
            _data.value = _data.value.copy(result = answer, version = _data.value.version + 1L)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Throwable) {
            report(error)
        }
    }

    suspend fun update(change: (TasksViewState) -> TasksViewState) {
        val current = _view.value
        val next = change(current)
        if (next == current) return
        _view.value = next
        storage?.let { s -> scope.launch { s.write(vaultId, next) } }
        queryOnly()
    }

    fun updateLocal(change: (TasksViewState) -> TasksViewState) {
        val current = _view.value
        val next = change(current)
        if (next == current) return
        _view.value = next
        storage?.let { s -> scope.launch { s.write(vaultId, next) } }
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun perform(message: UiText?, work: (TasksInterface) -> TaskChange): TaskChange? = try {
        val change = executor.run { work(core) }
        telemetry?.record(change)
        if (message != null) {
            recordToast(message = message, change = change)
        }
        _failure.value = null
        refresh()
        sync?.request()
        change
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        report(error)
        null
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun <T> run(work: (TasksInterface) -> T): T? = try {
        val value = executor.run { work(core) }
        _failure.value = null
        refresh()
        sync?.request()
        value
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        report(error)
        null
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun <T> read(work: (TasksInterface) -> T): T? = try {
        executor.run { work(core) }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        report(error)
        null
    }

    suspend fun undo() {
        val current = _undoable.value ?: return
        _undoable.value = null
        _toast.value = null
        perform(null) { it.undo(current.change) }
    }

    suspend fun undoFromToast(viaKeyboard: Boolean) {
        val current = _undoable.value ?: return
        val description = current.message
        undo()
        if (_failure.value != null) return
        val message =
            if (viaKeyboard) {
                UiText.Resource(R.string.tasks_undone_description, description)
            } else {
                UiText.Resource(R.string.tasks_changes_undone)
            }
        showPlainToast(message)
    }

    fun dismissToast(key: TasksToastKey) {
        if (_toast.value == key) {
            _toast.value = null
        }
    }

    fun toastUndoFor(key: TasksToastKey?): TasksUndo? {
        val undo = _undoable.value
        val matches =
            key != null &&
                undo != null &&
                key.change != null &&
                undo.change == key.change &&
                undo.message == key.message
        return if (matches) undo else null
    }

    internal fun recordToast(message: UiText, change: TaskChange) {
        _undoable.value = TasksUndo(message = message, change = change)
        _toast.value = TasksToastKey(message = message, change = change)
    }

    internal fun showPlainToast(message: UiText) {
        _undoable.value = null
        _toast.value = TasksToastKey(message = message, change = null)
    }

    internal fun trackChange(change: TaskChange) {
        telemetry?.record(change)
    }

    suspend fun sync() {
        sync?.syncNow()
        refresh()
    }

    fun localNow(): String = TaskDates.localInstant(clock())

    fun today(): String = TaskDates.key(clock())

    fun clearFailure() {
        _failure.value = null
    }

    fun project(id: String?): ProjectItem? = id?.let { _data.value.projectsById[it] }

    fun dueLabel(task: TaskItem, is24Hour: Boolean = false): TaskDueLabel? {
        val due = task.dueDate ?: return null
        return TaskDueLabel.make(
            date = due,
            time = task.dueTime,
            today = today(),
            isDone = task.isDone,
            is24Hour = is24Hour
        )
    }

    internal fun report(error: Throwable) {
        val mapped = mapping().userFacing(error)
        log.error("a task operation failed", LogDetail.Code(mapped.code))
        if (mapped.isUserVisible) {
            _failure.value = mapped
        }
    }

    private fun applySnapshot(snapshot: TasksPageSnapshot, now: ZonedDateTime) {
        lastQueriedDay = TaskDates.key(now)
        lastQueriedZone = now.zone
        _data.value = snapshot.toTasksData(_data.value.version + 1L)
    }

    companion object {
        fun merge(first: TaskChange?, second: TaskChange?): TaskChange = TaskChange(
            changed = first?.changed.orEmpty() + second?.changed.orEmpty(),
            created = first?.created.orEmpty() + second?.created.orEmpty(),
            deleted = first?.deleted.orEmpty() + second?.deleted.orEmpty(),
            removed = first?.removed.orEmpty() + second?.removed.orEmpty()
        )

        @Suppress("LongParameterList")
        suspend fun create(
            core: TasksInterface,
            parsing: TaskParsing = CoreTaskParsing,
            executor: CoreExecutor,
            sync: TasksSync?,
            storage: TasksViewStateStorage?,
            vaultId: String,
            scope: CoroutineScope,
            mapping: () -> ErrorMapping,
            telemetry: TasksTelemetry? = null,
            clock: () -> ZonedDateTime = { ZonedDateTime.now() }
        ): TasksStore {
            val saved = storage?.read(vaultId)
            return TasksStore(
                core = core,
                parsing = parsing,
                executor = executor,
                sync = sync,
                storage = storage,
                vaultId = vaultId,
                scope = scope,
                mapping = mapping,
                telemetry = telemetry,
                initialViewState = saved,
                initialRestoredState = saved != null,
                clock = clock
            )
        }
    }
}
