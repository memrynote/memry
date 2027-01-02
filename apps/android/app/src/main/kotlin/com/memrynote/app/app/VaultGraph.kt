package com.memrynote.app.app

import android.text.format.DateFormat
import androidx.annotation.MainThread
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import com.memrynote.app.app.shell.ShellContributions
import com.memrynote.app.app.shell.ShellNavigator
import com.memrynote.app.app.shell.VaultTabLayout
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.editor.metadata.CoreNoteMetadataWriter
import com.memrynote.app.editor.metadata.NoteMetadataWriting
import com.memrynote.app.features.notes.CoreNotesReader
import com.memrynote.app.features.notes.CoreNotesWriter
import com.memrynote.app.features.notes.CoreTagAdmin
import com.memrynote.app.features.notes.DeviceNotesBrowsePreferences
import com.memrynote.app.features.notes.NotesBrowsePreferences
import com.memrynote.app.features.notes.NotesBrowseStore
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.app.features.notes.NotesTelemetry
import com.memrynote.app.features.notes.NotesWriting
import com.memrynote.app.features.notes.TagAdmin
import com.memrynote.app.features.notes.blocks.AttachmentIntegrityCache
import com.memrynote.app.features.notes.observeNotesSyncSignals
import com.memrynote.app.features.notes.page.NotePageSlots
import com.memrynote.app.features.notes.page.SearchFindRequests
import com.memrynote.app.features.notes.page.VaultLinkIndexStore
import com.memrynote.app.features.notes.registerNotesFeature
import com.memrynote.app.features.notes.registerNotesNavigatorDestinations
import com.memrynote.app.features.notes.reminders.registerNoteRemindersSlots
import com.memrynote.app.features.reminders.AndroidReminderNotificationStrings
import com.memrynote.app.features.reminders.CoreReminderSettingsSource
import com.memrynote.app.features.reminders.InboxNotifications
import com.memrynote.app.features.reminders.ReminderActionStore
import com.memrynote.app.features.reminders.ReminderNotificationStrings
import com.memrynote.app.features.reminders.ReminderScheduler
import com.memrynote.app.features.reminders.ReminderSettingsSource
import com.memrynote.app.features.reminders.TasksStoreReminderActionStore
import com.memrynote.app.features.reminders.startReminderScheduling
import com.memrynote.app.features.search.CoreVaultSearch
import com.memrynote.app.features.search.VaultSearchIndex
import com.memrynote.app.features.settings.AppFeature
import com.memrynote.app.features.settings.AttachmentDownload
import com.memrynote.app.features.sync.AttachmentRedriver
import com.memrynote.app.features.sync.BackgroundTasks
import com.memrynote.app.features.sync.RealtimeHolder
import com.memrynote.app.features.sync.SyncTelemetry
import com.memrynote.app.features.sync.VaultFillStore
import com.memrynote.app.features.sync.VaultFilling
import com.memrynote.app.features.sync.VaultSignals
import com.memrynote.app.features.sync.VaultSyncScheduler
import com.memrynote.app.features.sync.VaultWorkScheduler
import com.memrynote.app.features.tasks.VaultGraphTasksSync
import com.memrynote.app.features.tasks.observeTasksSignals
import com.memrynote.app.features.tasks.registerTasksFeature
import com.memrynote.app.features.tasks.registerTasksNavigatorDestinations
import com.memrynote.app.features.tasks.store.DataStoreTasksViewStateStorage
import com.memrynote.app.features.tasks.store.ProjectEventLinks
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.TasksTelemetry
import com.memrynote.app.seams.VaultFiles
import com.memrynote.core.AppPhase
import com.memrynote.core.Reachable
import com.memrynote.core.StorageException
import com.memrynote.core.Vault
import com.memrynote.core.VaultSummary
import java.io.File
import java.time.Clock
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

@Suppress("LongParameterList")
class VaultGraph(
    val app: AppGraph,
    val summary: VaultSummary,
    val vault: Vault,
    val directory: File,
    val filler: VaultFilling? = null,
    private val workScheduler: VaultWorkScheduler? = app.workScheduler,
    private val phaseFlow: StateFlow<AppPhase>? = null,
    private val reachabilityFlow: StateFlow<Reachable>? = null,
    currentReachability: (() -> Reachable)? = null,
    downloadSetting: (() -> AttachmentDownload)? = null,
    errorMappingProvider: () -> ErrorMapping = { app.errorMapping },
    syncTelemetryProvider: () -> SyncTelemetry = { app.syncTelemetry },
    syncLog: Log = Log.sync,
    coreLog: Log = Log.core,
    private val wireLifecycleTriggers: Boolean = filler != null || phaseFlow != null || reachabilityFlow != null,
    private val wireReminderScheduling: Boolean = app.isStarted,
    headless: Boolean = false
) : AutoCloseable {
    val vaultId: String
        get() = summary.id

    val scope: CoroutineScope =
        CoroutineScope(
            SupervisorJob(app.scope.coroutineContext[Job]) +
                Dispatchers.Main.immediate +
                app.exceptionHandler
        )
    private val syncWiringJob: Job = SupervisorJob(scope.coroutineContext[Job])
    private val syncWiringScope: CoroutineScope =
        CoroutineScope(syncWiringJob + Dispatchers.Main.immediate + app.exceptionHandler)
    internal val screenStores = ScreenStores()
    val shell: ShellContributions = ShellContributions()
    val backgroundTasks: BackgroundTasks = BackgroundTasks()

    val signals: VaultSignals = filler?.signals ?: VaultSignals()
    val bodyLanded: SharedFlow<Unit>
        get() = signals.bodyLanded
    val inboxFilesDownloaded: SharedFlow<Unit>
        get() = signals.inboxFilesDownloaded
    val attachmentLanded: SharedFlow<Unit>
        get() = signals.attachmentLanded
    val indexRequested: SharedFlow<Unit>
        get() = signals.indexRequested

    private val _vaultReady = MutableStateFlow(true)
    val vaultReady: StateFlow<Boolean> = _vaultReady.asStateFlow()

    private val noFillLanded = MutableStateFlow(0)
    private val noFillPending = MutableStateFlow(false)

    val fill: VaultFillStore? =
        filler?.let { activeFiller ->
            val currentPhase = phaseFlow ?: app.lifecycle.phase
            VaultFillStore(
                filler = activeFiller,
                telemetry = syncTelemetryProvider(),
                mapping = errorMappingProvider(),
                scope = scope,
                initialForeground = currentPhase.value == AppPhase.FOREGROUND,
                log = syncLog
            )
        }

    val firstSyncLanded: StateFlow<Int>
        get() = fill?.landed ?: noFillLanded

    val isFirstSyncPending: StateFlow<Boolean>
        get() = fill?.isPending ?: noFillPending

    val redriver: AttachmentRedriver? =
        filler?.let { activeFiller ->
            val reach = currentReachability ?: { app.reachability.current() }
            val setting = downloadSetting ?: { app.localSettings.attachmentDownload.value }
            AttachmentRedriver(
                filler = activeFiller,
                reachability = reach,
                downloadSetting = setting,
                requestSync = ::requestSync,
                signals = signals,
                mapping = errorMappingProvider(),
                log = syncLog
            )
        }

    private val _searchIndex = MutableStateFlow<VaultSearchIndex?>(null)
    val searchIndex: StateFlow<VaultSearchIndex?> = _searchIndex.asStateFlow()

    val vaultLinkIndex: VaultLinkIndexStore = VaultLinkIndexStore(vaultId = vaultId, scope = scope)

    val sync: VaultSyncScheduler =
        VaultSyncScheduler(
            filler = filler,
            redriver = redriver,
            signals = signals,
            mapping = errorMappingProvider,
            scope = scope,
            onRemoteChanges = vaultLinkIndex::invalidate,
            syncLog = syncLog,
            coreLog = coreLog
        )

    val syncPasses: StateFlow<Int>
        get() = sync.passes

    val realtime: RealtimeHolder? =
        filler?.let { activeFiller ->
            RealtimeHolder(
                filler = activeFiller,
                requestSync = ::requestSync,
                phase = phaseFlow ?: app.lifecycle.phase,
                firstSyncPending = isFirstSyncPending,
                scope = scope,
                log = syncLog
            )
        }

    val tabLayout: StateFlow<VaultTabLayout> by lazy {
        val initial =
            VaultTabLayout.compact(app.tabOrder.saved.value) { tab ->
                tab.isShown(app.localSettings.enabledFeatures.value)
            }
        combine(app.tabOrder.saved, app.localSettings.enabledFeatures) { savedOrder, enabled ->
            VaultTabLayout.compact(savedOrder) { tab -> tab.isShown(enabled) }
        }.stateIn(scope = scope, started = SharingStarted.Eagerly, initialValue = initial)
    }

    val notesReader: NotesReading by lazy {
        CoreNotesReader(vault = vault, executor = app.executor)
    }

    val notesWriter: NotesWriting? by lazy {
        CoreNotesWriter(vault = vault, store = app.secureStore, executor = app.executor)
    }

    val noteMetadataWriter: NoteMetadataWriting? by lazy {
        notesWriter?.let { CoreNoteMetadataWriter(vault, app.secureStore, app.executor, notesTelemetry) }
    }

    val tagAdmin: TagAdmin? by lazy {
        CoreTagAdmin(
            vault = vault,
            store = app.secureStore,
            executor = app.executor,
            requestSync = ::requestSync,
            onVaultChanged = vaultLinkIndex::invalidate,
            mapping = errorMappingProvider
        )
    }

    val notesBrowsePrefs: NotesBrowsePreferences by lazy {
        DeviceNotesBrowsePreferences(app.prefs)
    }

    val notesTelemetry: NotesTelemetry by lazy {
        NotesTelemetry(telemetry = app.telemetry)
    }

    val imagesDirectory: File
        get() = File(directory, VaultFiles.IMAGES_DIRECTORY_NAME)

    val attachmentIntegrityCache: AttachmentIntegrityCache = AttachmentIntegrityCache()

    val searchFindRequests: SearchFindRequests = SearchFindRequests()

    val notePageSlots: NotePageSlots = NotePageSlots()

    val notesBrowseStore: NotesBrowseStore by lazy {
        NotesBrowseStore(
            reader = notesReader,
            writer = notesWriter,
            filler = filler,
            canSetIcon = notesWriter != null,
            requestSyncProvider = ::requestSync,
            newNotesFolderProvider = { app.localSettings.newNotesFolder.value },
            mapping = errorMappingProvider,
            telemetry = notesTelemetry,
            prefs = notesBrowsePrefs,
            scope = scope,
            linkIndexStore = vaultLinkIndex
        ).also { store ->
            observeNotesSyncSignals(this, store)
        }
    }

    private val tasksHandle: Pair<TasksStore?, UserFacingError?> by lazy {
        @Suppress("TooGenericExceptionCaught")
        try {
            val core = vault.tasks(app.secureStore)
            shell.onClose { core.close() }
            val store =
                TasksStore(
                    core = core,
                    executor = app.executor,
                    sync = VaultGraphTasksSync(this),
                    storage = DataStoreTasksViewStateStorage(app.tasksPrefs),
                    preferences = app.tasksPrefs,
                    notesReader = notesReader,
                    scheduler = reminderScheduler,
                    notificationCenter = app.notificationCenter,
                    vaultId = vaultId,
                    scope = scope,
                    mapping = errorMappingProvider,
                    telemetry = TasksTelemetry(telemetry = app.telemetry),
                    log = coreLog
                )
            observeTasksSignals(this, store)
            store to null
        } catch (error: Throwable) {
            val mapped = errorMappingProvider().userFacing(error)
            coreLog.error("tasks store failed to open", LogDetail.Code(mapped.code))
            null to mapped
        }
    }

    val projectEventLinks: ProjectEventLinks? = null

    val tasksStore: TasksStore?
        get() = tasksHandle.first

    val tasksInitFailure: UserFacingError?
        get() = tasksHandle.second

    val reminderNotificationStrings: ReminderNotificationStrings by lazy {
        AndroidReminderNotificationStrings(app.appContext)
    }

    val reminderSettingsSource: ReminderSettingsSource by lazy {
        CoreReminderSettingsSource(
            vault = vault,
            store = app.secureStore,
            executor = app.executor,
            mapping = errorMappingProvider,
            log = coreLog
        )
    }

    val reminderScheduler: ReminderScheduler by lazy {
        ReminderScheduler(
            due = { tasksStore?.read { it.dueReminders(null) } },
            center = app.notificationCenter,
            access = app.notificationAccess,
            tasksOn = { app.localSettings.isOn(AppFeature.TASKS) },
            clock = Clock.systemDefaultZone(),
            scope = scope,
            vaultId = vaultId,
            settings = reminderSettingsSource,
            strings = reminderNotificationStrings,
            is24HourProvider = { DateFormat.is24HourFormat(app.appContext) }
        )
    }

    val inboxNotifications: InboxNotifications by lazy {
        InboxNotifications(
            center = app.notificationCenter,
            access = app.notificationAccess,
            clock = Clock.systemDefaultZone(),
            scope = scope,
            vaultId = vaultId,
            strings = reminderNotificationStrings
        )
    }

    internal val reminderActionStore: ReminderActionStore?
        get() = tasksStore?.let(::TasksStoreReminderActionStore)

    val navigator: ShellNavigator by lazy {
        ShellNavigator(
            snapshot = app.launchSnapshot,
            contributions = shell,
            layout = tabLayout,
            isShown = { tab -> tab.isShown(app.localSettings.enabledFeatures.value) },
            telemetry = app.telemetry,
            scope = scope
        ).also { nav ->
            registerNotesNavigatorDestinations(nav)
            registerTasksNavigatorDestinations(nav, this)
        }
    }

    var isHeadless: Boolean = headless
        private set

    init {
        if (wireReminderScheduling) {
            backgroundTasks.register("reminder-refill") { graph ->
                app.coldNotificationActions.drainPendingForVault(graph.vaultId, graph.reminderActionStore, null)
                graph.reminderScheduler.refill()
            }
        }
        if (!headless) startForeground()
    }

    internal fun startForeground() {
        isHeadless = false
        if (app.isStarted) scope.launch { openSearchIndex() }
        registerNotesFeature(this)
        registerNoteRemindersSlots(this)
        registerTasksFeature(this)
        if (wireReminderScheduling) {
            startReminderScheduling(this)
        }
        workScheduler?.enqueuePeriodic()
        if (wireLifecycleTriggers) {
            startVaultSyncWiring()
        }
    }

    private suspend fun openSearchIndex() {
        try {
            val handle = app.executor.run { vault.search(null) }
            scope.coroutineContext[Job]?.invokeOnCompletion { app.executor.enqueue { handle.close() } }
            val owner = VaultSearchIndex(CoreVaultSearch(handle, app.executor), scope, app.errorMapping)
            _searchIndex.value = owner
            owner.start(indexRequested, firstSyncLanded)
        } catch (error: StorageException) {
            Log.storage.error(
                "the search index could not open",
                LogDetail.Code(app.errorMapping.userFacing(error).code)
            )
        }
    }

    fun requestSync() {
        signals.emitIndexRequested()
        if (!isFirstSyncPending.value) {
            sync.request()
        }
    }

    fun pauseSync() {
        syncWiringJob.cancel()
        realtime?.close()
        fill?.close()
        sync.close()
    }

    fun setVaultReady(ready: Boolean) {
        _vaultReady.value = ready
    }

    @Composable
    fun <T : Any> screenStore(key: String, create: () -> T): T {
        val owner = LocalScreenStoreOwner.current
        return remember(owner, key) { screenStores.get(owner, key, create) }
    }

    @MainThread
    fun releaseScreenStores(owner: Any) {
        screenStores.release(owner)
    }

    private fun startVaultSyncWiring() {
        val observedPhase = phaseFlow ?: app.lifecycle.phase
        val observedReachability = reachabilityFlow ?: app.reachability.state

        realtime?.start()

        syncWiringScope.launch {
            var startedSync = false
            var wasPending = isFirstSyncPending.value
            isFirstSyncPending.collect { pending ->
                val finished = !pending && (!startedSync || wasPending)
                wasPending = pending
                if (finished) {
                    if (!startedSync) {
                        startedSync = true
                        sync.start()
                    } else {
                        syncWiringScope.launch { sync.syncNow() }
                    }
                }
            }
        }

        syncWiringScope.launch {
            observedPhase.onEach { fill?.setForeground(it == AppPhase.FOREGROUND) }.drop(1).collect { nextPhase ->
                when (nextPhase) {
                    AppPhase.FOREGROUND -> {
                        if (!isFirstSyncPending.value) {
                            syncWiringScope.launch { sync.syncNow() }
                        }
                    }

                    AppPhase.BACKGROUND -> {
                        if (sync.hasPendingWork()) {
                            workScheduler?.enqueueFinish()
                        }
                    }

                    AppPhase.EXPIRING -> Unit
                }
            }
        }

        if (redriver != null) {
            syncWiringScope.launch {
                observedReachability.drop(1).collect {
                    redriver.redrive()
                }
            }
        }

        syncWiringScope.launch {
            signals.syncPassSucceeded.collect {
                app.appFlow.onSyncPassSucceeded()
            }
        }
    }

    @MainThread
    override fun close() {
        var failure: Exception? = null
        syncWiringJob.cancel()
        vaultLinkIndex.clear()
        realtime?.close()
        fill?.close()
        sync.close()
        if (!isHeadless) workScheduler?.cancelAll()
        try {
            shell.runCloseActions()
        } catch (
            @Suppress("TooGenericExceptionCaught")
            error: Exception
        ) {
            failure = error
        }
        try {
            screenStores.close()
        } catch (
            @Suppress("TooGenericExceptionCaught")
            error: Exception
        ) {
            val first = failure
            if (first == null) {
                failure = error
            } else if (first !== error) {
                first.addSuppressed(error)
            }
        } finally {
            scope.cancel()
            filler?.close()
            vault.close()
        }
        failure?.let { throw it }
    }
}
