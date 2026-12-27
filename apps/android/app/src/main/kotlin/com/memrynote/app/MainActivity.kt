package com.memrynote.app

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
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
            Box(modifier = Modifier.semantics { testTagsAsResourceId = true }) {
                AppRoot(graph = graph)
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        DebugFlags.apply(intent, graph)
    }
}
