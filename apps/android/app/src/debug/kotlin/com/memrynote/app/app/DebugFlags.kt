package com.memrynote.app.app

import android.content.Intent

object DebugFlags {
    private class Flag(val name: String, val apply: (Intent, AppGraph) -> Unit)

    private val flags: List<Flag> = emptyList()

    fun apply(intent: Intent, graph: AppGraph) {
        for (flag in flags) {
            if (intent.hasExtra("memry.${flag.name}")) {
                flag.apply(intent, graph)
            }
        }
    }
}
