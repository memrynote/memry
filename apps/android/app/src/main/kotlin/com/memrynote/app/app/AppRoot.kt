package com.memrynote.app.app

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.runtime.rememberNavBackStack
import androidx.navigation3.runtime.rememberSaveableStateHolderNavEntryDecorator
import androidx.navigation3.ui.NavDisplay
import com.memrynote.app.features.auth.AuthGate

@Composable
fun AppRoot(graph: AppGraph) {
    CompositionLocalProvider(LocalLaunchSnapshot provides graph.launchSnapshot) {
        val backStack = rememberNavBackStack(Route.Auth)
        NavDisplay(
            backStack = backStack,
            entryDecorators = listOf(rememberSaveableStateHolderNavEntryDecorator()),
            entryProvider =
                entryProvider {
                    entry<Route.Auth> {
                        LaunchedEffect(graph.authStartup) {
                            graph.authStartup.begin()
                        }
                        AuthGate(
                            startup = graph.authStartup,
                            deviceNoun = graph.thisDevice.noun
                        )
                    }
                }
        )
    }
}
