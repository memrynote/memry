package com.memrynote.app

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.app.AppRoot
import com.memrynote.app.app.DebugFlags
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.seams.AndroidNotificationCenter

class MainActivity : ComponentActivity() {
    private val graph
        get() = (application as MemryApplication).graph

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        graph.activityHost.attach(this)
        if (savedInstanceState == null) {
            DebugFlags.apply(intent, graph)
            if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0) {
                routeIncomingIntent(intent)
            }
        }
        setContent {
            val appearance by graph.appearance.appearance.collectAsStateWithLifecycle()
            MemryTheme(appearance = appearance) {
                Box(modifier = Modifier.semantics { testTagsAsResourceId = true }) {
                    AppRoot(graph = graph)
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        DebugFlags.apply(intent, graph)
        routeIncomingIntent(intent)
    }

    private fun routeIncomingIntent(intent: Intent) {
        val notificationTap = AndroidNotificationCenter.parseTapFromIntent(intent)
        if (notificationTap != null) {
            graph.handleNotificationTap(notificationTap)
        } else {
            intent.data?.let { graph.appLinks.accept(it) }
        }
    }

    override fun onDestroy() {
        graph.activityHost.detach(this)
        super.onDestroy()
    }
}
