package com.memrynote.app

import android.app.Application
import com.memrynote.app.app.AppGraph

class MemryApplication : Application() {
    val graph: AppGraph by lazy { AppGraph(this) }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        graph.blockRenderer.onTrimMemory(level)
    }

    override fun onCreate() {
        super.onCreate()
        graph.start(this)
    }
}
