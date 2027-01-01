package com.memrynote.app.app

import android.app.Activity
import android.app.Application
import android.content.Context
import android.os.Bundle
import android.os.UserManager
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.Preferences
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import com.memrynote.app.BuildConfig
import com.memrynote.app.app.links.AppLinks
import com.memrynote.app.app.shell.VaultTabOrder
import com.memrynote.app.core.AndroidErrorStrings
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.ThisDevice
import com.memrynote.app.core.coreExceptionHandler
import com.memrynote.app.core.telemetry.AndroidProcessExitSource
import com.memrynote.app.core.telemetry.ExitReporter
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryLaunch
import com.memrynote.app.core.telemetry.TelemetryQueueStore
import com.memrynote.app.design.AppearanceState
import com.memrynote.app.features.auth.AuthStartup
import com.memrynote.app.features.auth.ShellErrors
import com.memrynote.app.features.notes.render.BlockWebRenderer
import com.memrynote.app.features.reminders.ColdNotificationActions
import com.memrynote.app.features.reminders.CoreColdVaultActionExecutor
import com.memrynote.app.features.reminders.NotificationResponseRouter
import com.memrynote.app.features.reminders.PendingNotificationActions
import com.memrynote.app.features.settings.LocalSettings
import com.memrynote.app.features.sync.AttachmentRefusals
import com.memrynote.app.features.sync.CoreVaultFillerMint
import com.memrynote.app.features.sync.LocalSeedingMint
import com.memrynote.app.features.sync.SyncTelemetry
import com.memrynote.app.features.sync.VaultFillerMinting
import com.memrynote.app.features.sync.VaultFilling
import com.memrynote.app.features.sync.VaultSignals
import com.memrynote.app.features.sync.VaultWorkScheduler
import com.memrynote.app.features.sync.WorkManagerVaultWorkScheduler
import com.memrynote.app.features.unlock.AccountKeyConfirmationStore
import com.memrynote.app.features.vaults.BackgroundVault
import com.memrynote.app.features.vaults.CoreVaultOpener
import com.memrynote.app.features.vaults.IdentityEnsuringOpener
import com.memrynote.app.features.vaults.LocalVaultStore
import com.memrynote.app.features.vaults.OpenVaultHost
import com.memrynote.app.features.vaults.OpenedVault
import com.memrynote.app.seams.AndroidNotificationCenter
import com.memrynote.app.seams.ArmedNotification
import com.memrynote.app.seams.ArmedNotifications
import com.memrynote.app.seams.AtomicSecretFiles
import com.memrynote.app.seams.CameraPermission
import com.memrynote.app.seams.CredentialManagerGoogleSignIn
import com.memrynote.app.seams.DefaultNetworkSource
import com.memrynote.app.seams.KeystoreProbe
import com.memrynote.app.seams.KeystoreSecretBox
import com.memrynote.app.seams.KeystoreSecureStore
import com.memrynote.app.seams.NotificationAccess
import com.memrynote.app.seams.NotificationTap
import com.memrynote.app.seams.OkHttpTransport
import com.memrynote.app.seams.OkHttpWebFetch
import com.memrynote.app.seams.PathReachability
import com.memrynote.app.seams.ProcessExchangeHold
import com.memrynote.app.seams.QrCodeScanner
import com.memrynote.app.seams.SecretBox
import com.memrynote.app.seams.SecretFiles
import com.memrynote.app.seams.StoragePaths
import com.memrynote.app.seams.SystemFileAttributes
import com.memrynote.app.seams.VaultFiles
import com.memrynote.app.seams.WebFetching
import com.memrynote.core.RuntimeHost
import com.memrynote.core.SecureStoreException
import com.memrynote.core.Vault
import com.memrynote.core.VaultSummary
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

private const val ACTION_BUDGET_MS = 8_000L

class AppGraph(
    application: Application,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    workSchedulerOverride: VaultWorkScheduler? = null
) : OpenVaultHost() {
    val appContext: Context = application.applicationContext
    val syncEnvironmentName: String = BuildConfig.MEMRY_SYNC_ENVIRONMENT

    @Volatile
    var syncEnvironmentOverride: String? = null

    val activityHost: ActivityHost = ActivityHost(fallbackContext = appContext)
    val executor: CoreExecutor = CoreExecutor()
    val appearance: AppearanceState = AppearanceState()

    val thisDevice: ThisDevice by lazy { ThisDevice(appContext) }
    val errorMapping: ErrorMapping by lazy { ErrorMapping(AndroidErrorStrings(appContext)) }
    val shellErrors: ShellErrors by lazy { ShellErrors(AndroidErrorStrings(appContext)) }
    val exceptionHandler: CoroutineExceptionHandler = coreExceptionHandler(mapping = { errorMapping })
    val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate + exceptionHandler)

    internal val blockRenderer = BlockWebRenderer(appContext, scope)

    val paths: StoragePaths by lazy { StoragePaths(appContext) }
    val prefs: DevicePrefs by lazy { DevicePrefs.create(paths, scope) }
    val tasksPrefs: DataStore<Preferences> by lazy {
        val parentJob = scope.coroutineContext[kotlinx.coroutines.Job]
        PreferenceDataStoreFactory.create(
            scope = CoroutineScope(SupervisorJob(parentJob) + ioDispatcher),
            produceFile = {
                val file = paths.dataStore("tasks.preferences_pb")
                file.parentFile?.mkdirs()
                file
            }
        )
    }
    val telemetry: Telemetry by lazy {
        Telemetry(
            store = TelemetryQueueStore.inPaths(paths),
            scope = scope
        )
    }
    val syncTelemetry: SyncTelemetry by lazy {
        SyncTelemetry(
            telemetry = telemetry,
            mapping = errorMapping,
            scope = scope
        )
    }
    val attachmentRefusals: AttachmentRefusals by lazy { AttachmentRefusals() }

    @Volatile
    private var processWorkScheduler: VaultWorkScheduler? = workSchedulerOverride

    val workScheduler: VaultWorkScheduler?
        get() = processWorkScheduler

    private val secretBox: SecretBox by lazy { KeystoreSecretBox() }
    private val secretFiles: SecretFiles by lazy { AtomicSecretFiles(paths.secureStore) }
    internal val userUnlocked: () -> Boolean = {
        appContext.getSystemService(UserManager::class.java)?.isUserUnlocked ?: false
    }

    val shell: ShellState by lazy {
        ShellState(
            probe =
                KeystoreProbe(
                    box = secretBox,
                    files = secretFiles,
                    userUnlocked = userUnlocked,
                    mapping = errorMapping
                ),
            mapping = errorMapping
        )
    }
    val secureStore: KeystoreSecureStore by lazy {
        KeystoreSecureStore(
            emitter = shell.emitter,
            box = secretBox,
            files = secretFiles,
            userUnlocked = userUnlocked
        )
    }
    val vaultFiles: VaultFiles by lazy {
        VaultFiles(
            emitter = shell.emitter,
            paths = paths,
            attributes = SystemFileAttributes(appContext)
        )
    }
    val reachability: PathReachability by lazy {
        PathReachability(
            emitter = shell.emitter,
            source = DefaultNetworkSource(appContext)
        )
    }
    val exchangeHold: ProcessExchangeHold by lazy {
        ProcessExchangeHold(
            context = appContext,
            isForeground = {
                ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
            }
        )
    }
    val transport: OkHttpTransport by lazy {
        OkHttpTransport(
            emitter = shell.emitter,
            exchangeHold = exchangeHold
        )
    }
    val webFetch: WebFetching by lazy { OkHttpWebFetch() }
    val keyConfirmation: AccountKeyConfirmationStore by lazy { AccountKeyConfirmationStore(prefs) }
    val cameraPermission: CameraPermission by lazy {
        CameraPermission(
            context = appContext,
            prefs = prefs,
            host = activityHost,
            emitter = shell.emitter
        )
    }
    val qrScanner: QrCodeScanner by lazy {
        QrCodeScanner(
            context = appContext,
            permission = cameraPermission,
            host = activityHost
        )
    }
    val launchSnapshot: LaunchSnapshot by lazy { LaunchSnapshot(prefs) }
    val localSettings: LocalSettings by lazy {
        LocalSettings(
            prefs = prefs,
            telemetry = telemetry,
            scope = scope
        )
    }
    val tabOrder: VaultTabOrder by lazy { VaultTabOrder(prefs = prefs) }
    val appLinks: AppLinks by lazy { AppLinks(telemetry = telemetry) }
    val notificationLedger: ArmedNotifications by lazy {
        ArmedNotifications(file = paths.notificationLedger, ioDispatcher = ioDispatcher)
    }
    val notificationCenter: AndroidNotificationCenter by lazy {
        AndroidNotificationCenter(context = appContext, ledger = notificationLedger)
    }
    val notificationAccess: NotificationAccess by lazy {
        NotificationAccess(
            context = appContext,
            prefs = prefs,
            host = activityHost,
            center = notificationCenter
        )
    }
    val pendingNotificationActions: PendingNotificationActions by lazy {
        PendingNotificationActions(file = paths.pendingNotificationActions, ioDispatcher = ioDispatcher)
    }
    val coldNotificationActions: ColdNotificationActions by lazy {
        ColdNotificationActions(
            center = notificationCenter,
            access = notificationAccess,
            pending = pendingNotificationActions,
            coldExecutor = CoreColdVaultActionExecutor(app = this)
        )
    }
    val localVaultStore: LocalVaultStore by lazy {
        LocalVaultStore(
            prefs = prefs,
            telemetry = telemetry,
            isTablet = thisDevice.isTablet
        )
    }
    val lifecycle: AppLifecycle by lazy { AppLifecycle() }
    val runtimeHost: Deferred<RuntimeHost> by lazy {
        scope.async {
            executor.run { RuntimeHost() }
        }
    }
    val authStartup: AuthStartup by lazy {
        AuthStartup(
            app = this,
            google = {
                CredentialManagerGoogleSignIn.create(
                    appContext = appContext,
                    serverClientId = BuildConfig.MEMRY_GOOGLE_SERVER_CLIENT_ID,
                    host = activityHost
                )
            }
        )
    }
    val appFlow: AppFlow by lazy { AppFlow(this) }

    val vaultOpener by lazy {
        IdentityEnsuringOpener(CoreVaultOpener(vaultFiles, executor), secureStore, executor)
    }
    val openVault: StateFlow<VaultGraph?> = vaultOwner.published

    private val started = AtomicBoolean(false)

    val isStarted: Boolean
        get() = started.get()

    fun start(application: Application) {
        if (!started.compareAndSet(false, true)) return
        if (processWorkScheduler == null) {
            processWorkScheduler = WorkManagerVaultWorkScheduler(appContext)
        }

        // Read smallestScreenWidthDp on the main thread once at launch.
        thisDevice
        notificationCenter.ensureChannels()
        // Register the background exchange hold observer (ProcessLifecycleOwner requires main thread).
        ProcessLifecycleOwner.get().lifecycle.addObserver(exchangeHold)
        Log.attachTelemetry { message, code, subsystem ->
            telemetry.logged(message, code, subsystem)
        }
        // Start loading the native library and tokio runtime off the main thread.
        runtimeHost.start()
        // Start network reachability tracking and the event-hub consumer off the main thread
        // so ConnectivityManager IPC, HandlerThread startup, and StoragePaths do not block onCreate.
        scope.launch(ioDispatcher) { reachability }
        scope.launch(ioDispatcher) { shell.consume() }

        // Load DevicePrefs, restore launch snapshot, start telemetry, and report prior exits off the main thread.
        scope.launch(ioDispatcher) {
            prefs.loaded.await()
            launchSnapshot.reload()
            localSettings.reload()
            tabOrder.reload()
            appFlow.reloadPrefs()
            TelemetryLaunch.start(
                prefs = prefs,
                versionName = BuildConfig.VERSION_NAME,
                environmentName = syncEnvironmentName,
                telemetry = telemetry
            )
            ExitReporter(
                source = AndroidProcessExitSource(appContext),
                prefs = prefs,
                telemetry = telemetry
            ).report()
        }

        lifecycle.onForeground {
            shell.foregrounded()
            authStartup.onForeground()
            appFlow.onForeground()
            scope.launch { telemetry.becameActive() }
            scope.launch {
                val host = runtimeHost.await()
                executor.run { host.onForeground() }
            }
        }
        lifecycle.onBackground {
            scope.launch { telemetry.becameInactive() }
            scope.launch {
                val host = runtimeHost.await()
                executor.run { host.onBackground() }
            }
        }

        application.registerActivityLifecycleCallbacks(
            object : Application.ActivityLifecycleCallbacks {
                override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit

                override fun onActivityStarted(activity: Activity) = Unit

                override fun onActivityResumed(activity: Activity) = Unit

                override fun onActivityPaused(activity: Activity) = Unit

                override fun onActivityStopped(activity: Activity) {
                    launchSnapshot.flush()
                }

                override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit

                override fun onActivityDestroyed(activity: Activity) = Unit
            }
        )
    }

    private val backgroundVault by lazy {
        BackgroundVault(
            this,
            vaultOpener,
            launchSnapshot,
            localVaultStore,
            secureStore,
            keyConfirmation,
            userUnlocked,
            authStartup::restoredSession
        )
    }

    internal suspend fun withBackgroundVault(expectedId: String? = null, work: suspend (VaultGraph) -> Unit): Boolean {
        if (!userUnlocked()) throw SecureStoreException.Locked()
        runtimeHost.await()
        prefs.loaded.await()
        launchSnapshot.reload()
        localSettings.reload()
        return backgroundVault.use(expectedId, work)
    }

    fun launchIo(block: suspend CoroutineScope.() -> Unit) {
        scope.launch(ioDispatcher) { block() }
    }

    fun handleNotificationTap(tap: NotificationTap) {
        scope.launch {
            NotificationResponseRouter.handleTap(
                tap = tap,
                scheduler = openVault.value?.reminderScheduler,
                center = notificationCenter,
                appLinks = appLinks
            )
        }
    }

    suspend fun handleNotificationAction(
        action: String,
        tap: NotificationTap,
        sourceNotification: ArmedNotification? = null
    ) {
        // A queued CoreExecutor call may outlive cancellation. The broadcast cannot wait for it to unwind.
        val handling = scope.async(ioDispatcher) {
            coldNotificationActions.handle(
                action = action,
                tap = tap,
                sourceNotification = sourceNotification,
                openVault = { openVault.value }
            )
        }
        try {
            withTimeoutOrNull(ACTION_BUDGET_MS) { handling.await() }
                ?: Log.app.notice("notification action exceeded the receiver deadline")
        } finally {
            handling.cancel()
        }
    }

    fun fillerMint(): VaultFillerMinting? {
        val coreSession = authStartup.coreSession ?: return null
        val coreMint =
            CoreVaultFillerMint(
                session = coreSession,
                executor = executor,
                signalsFactory = ::VaultSignals,
                telemetry = syncTelemetry,
                refusals = attachmentRefusals
            )
        return LocalSeedingMint(
            inner = coreMint,
            local = localVaultStore,
            prefs = prefs,
            executor = executor
        )
    }

    override fun openVaultGraph(
        summary: VaultSummary,
        vault: Vault,
        directory: File,
        filler: VaultFilling?
    ): VaultGraph = vaultOwner.publish(this, summary, OpenedVault(vault, directory), filler)

    override fun pauseVaultSync() {
        vaultOwner.invalidate()
        openVault.value?.pauseSync()
    }

    override fun closeVaultGraph() = vaultOwner.close()
}
