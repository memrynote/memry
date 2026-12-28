package com.memrynote.app.app

import android.content.Intent
import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.features.settings.AppFeature
import java.util.Locale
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
            },
            Flag("featureOff") { intent, graph ->
                toggleFeatures(intent.getStringExtra("memry.featureOff"), on = false, graph = graph)
            },
            Flag("featureOn") { intent, graph ->
                toggleFeatures(intent.getStringExtra("memry.featureOn"), on = true, graph = graph)
            }
        )

    private fun toggleFeatures(raw: String?, on: Boolean, graph: AppGraph) {
        val ids = raw?.split(',')?.map { it.trim().lowercase(Locale.ROOT) }.orEmpty()
        for (id in ids) {
            val feature = AppFeature.fromId(id) ?: continue
            graph.localSettings.set(feature, on)
        }
    }

    fun apply(intent: Intent, graph: AppGraph) {
        for (flag in flags) {
            if (intent.hasExtra("memry.${flag.name}")) {
                flag.apply(intent, graph)
            }
        }
    }
}
