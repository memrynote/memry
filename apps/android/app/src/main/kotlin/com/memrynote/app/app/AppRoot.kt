package com.memrynote.app.app

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect

@Composable
fun AppRoot(graph: AppGraph) {
    LaunchedEffect(graph.authStartup) {
        graph.appFlow.start()
        graph.authStartup.begin()
    }
    CompositionLocalProvider(LocalLaunchSnapshot provides graph.launchSnapshot) {
        AppContent(
            flow = graph.appFlow,
            startup = graph.authStartup,
            openVault = graph.openVault,
            device = graph.thisDevice
        )
    }
}
