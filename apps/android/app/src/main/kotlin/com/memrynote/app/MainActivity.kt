package com.memrynote.app

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.memrynote.app.app.AppRoot
import com.memrynote.app.app.DebugFlags

class MainActivity : ComponentActivity() {
    private val graph
        get() = (application as MemryApplication).graph

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (savedInstanceState == null) {
            DebugFlags.apply(intent, graph)
        }
        setContent {
            AppRoot(graph = graph)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        DebugFlags.apply(intent, graph)
    }
}
