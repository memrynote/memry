package com.memrynote.app.app

import android.app.Activity
import android.app.Application
import android.content.Context
import android.os.Bundle
import android.os.UserManager
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import com.memrynote.app.BuildConfig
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
import com.memrynote.app.features.unlock.AccountKeyConfirmationStore
import com.memrynote.app.seams.AtomicSecretFiles
import com.memrynote.app.seams.CameraPermission
import com.memrynote.app.seams.CredentialManagerGoogleSignIn
import com.memrynote.app.seams.DefaultNetworkSource
import com.memrynote.app.seams.KeystoreProbe
import com.memrynote.app.seams.KeystoreSecretBox
import com.memrynote.app.seams.KeystoreSecureStore
import com.memrynote.app.seams.OkHttpTransport
import com.memrynote.app.seams.PathReachability
import com.memrynote.app.seams.ProcessExchangeHold
import com.memrynote.app.seams.QrCodeScanner
import com.memrynote.app.seams.SecretBox
import com.memrynote.app.seams.SecretFiles
import com.memrynote.app.seams.StoragePaths
import com.memrynote.app.seams.SystemFileAttributes
import com.memrynote.app.seams.VaultFiles
import com.memrynote.core.RuntimeHost
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.launch

class AppGraph(application: Application, private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO) {
    val appContext: Context = application.applicationContext
    val syncEnvironmentName: String = BuildConfig.MEMRY_SYNC_ENVIRONMENT

    @Volatile
    var syncEnvironmentOverride: String? = null

    val activityHost: ActivityHost = ActivityHost(fallbackContext = appContext)
    val executor: CoreExecutor = CoreExecutor()
    val appearance: AppearanceState = AppearanceState()

    val thisDevice: ThisDevice by lazy { ThisDevice(appContext) }
    val errorMapping: ErrorMapping by lazy { ErrorMapping(AndroidErrorStrings(appContext), thisDevice) }
    val shellErrors: ShellErrors by lazy { ShellErrors(AndroidErrorStrings(appContext)) }
    val exceptionHandler: CoroutineExceptionHandler = coreExceptionHandler(mapping = { errorMapping })
    val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate + exceptionHandler)

    val paths: StoragePaths by lazy { StoragePaths(appContext) }
    val prefs: DevicePrefs by lazy { DevicePrefs.create(paths, scope) }
    val telemetry: Telemetry by lazy {
        Telemetry(
            store = TelemetryQueueStore.inPaths(paths),
            scope = scope
        )
    }

    private val secretBox: SecretBox by lazy { KeystoreSecretBox() }
    private val secretFiles: SecretFiles by lazy { AtomicSecretFiles(paths.secureStore) }
    private val userUnlocked: () -> Boolean = {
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

    private val started = AtomicBoolean(false)

    fun start(application: Application) {
        if (!started.compareAndSet(false, true)) return

        // Read smallestScreenWidthDp on the main thread once at launch.
        thisDevice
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

    fun openVaultGraph(vaultId: String, directory: File): VaultGraph =
        VaultGraph(app = this, vaultId = vaultId, directory = directory)
}
