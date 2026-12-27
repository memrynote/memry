package com.memrynote.app.app

import android.content.Intent
import com.memrynote.app.core.DevicePrefs
import kotlinx.coroutines.launch

object DebugFlags {
    private class Flag(val name: String, val apply: (Intent, AppGraph) -> Unit)

    private val flags: List<Flag> =
        listOf(
            Flag("telemetry") { intent, graph ->
                if (intent.getBooleanExtra("memry.telemetry", false)) {
                    graph.prefs.set(DevicePrefs.Keys.debugTelemetry, true)
                    graph.scope.launch { graph.telemetry.setAllowed(true) }
                }
            },
            Flag("syncEnvironment") { intent, graph ->
                graph.syncEnvironmentOverride = intent.getStringExtra("memry.syncEnvironment")
            }
        )

    fun apply(intent: Intent, graph: AppGraph) {
        for (flag in flags) {
            if (intent.hasExtra("memry.${flag.name}")) {
                flag.apply(intent, graph)
            }
        }
    }
}
