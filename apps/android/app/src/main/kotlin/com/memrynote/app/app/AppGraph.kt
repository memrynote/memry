package com.memrynote.app.app

import android.app.Activity
import android.app.Application
import android.content.Context
import android.os.Bundle
import com.memrynote.app.BuildConfig
import com.memrynote.app.app.scaffold.ScaffoldStore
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
import com.memrynote.core.RuntimeHost
import com.memrynote.core.coreVersion
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.launch

class AppGraph(application: Application) {
    val appContext: Context = application.applicationContext
    val syncEnvironmentName: String = BuildConfig.MEMRY_SYNC_ENVIRONMENT
    val executor: CoreExecutor = CoreExecutor()
    val appearance: AppearanceState = AppearanceState()

    val thisDevice: ThisDevice by lazy { ThisDevice(appContext) }
    val errorMapping: ErrorMapping by lazy { ErrorMapping(AndroidErrorStrings(appContext), thisDevice) }
    val exceptionHandler: CoroutineExceptionHandler = coreExceptionHandler(mapping = { errorMapping })
    val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate + exceptionHandler)

    val prefs: DevicePrefs by lazy { DevicePrefs.create(appContext.noBackupFilesDir, scope) }
    val telemetry: Telemetry by lazy {
        Telemetry(
            store = TelemetryQueueStore.inNoBackup(appContext.noBackupFilesDir),
            scope = scope
        )
    }
    val shell: ShellState by lazy {
        ShellState(
            probe = SecureStoreProbe { SecureStoreAvailability.UNDETERMINED },
            mapping = errorMapping
        )
    }
    val launchSnapshot: LaunchSnapshot by lazy { LaunchSnapshot(prefs) }
    val lifecycle: AppLifecycle by lazy { AppLifecycle() }
    val runtimeHost: Deferred<RuntimeHost> by lazy {
        scope.async {
            executor.run { RuntimeHost() }
        }
    }
    val scaffoldStore: ScaffoldStore =
        ScaffoldStore(
            readVersion = ::coreVersion,
            runWork = executor::run
        )

    private val started = AtomicBoolean(false)

    fun start(application: Application) {
        if (!started.compareAndSet(false, true)) return

        // Read smallestScreenWidthDp on the main thread once at launch.
        thisDevice
        Log.attachTelemetry { message, code, subsystem ->
            telemetry.logged(message, code, subsystem)
        }
        // Start loading the native library and tokio runtime off the main thread.
        runtimeHost.start()
        // Start the single event-hub consumer.
        scope.launch { shell.consume() }

        // Kick off DevicePrefs load, then launch telemetry and report prior exits.
        prefs.loaded.start()
        scope.launch {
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
