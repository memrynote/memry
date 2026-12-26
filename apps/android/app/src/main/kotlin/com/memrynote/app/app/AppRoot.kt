package com.memrynote.app.app

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.runtime.rememberNavBackStack
import androidx.navigation3.runtime.rememberSaveableStateHolderNavEntryDecorator
import androidx.navigation3.ui.NavDisplay
import com.memrynote.app.app.scaffold.ScaffoldScreen
import com.memrynote.app.app.scaffold.ScaffoldState

@Composable
fun AppRoot(graph: AppGraph) {
    val colors = if (isSystemInDarkTheme()) darkColorScheme() else lightColorScheme()
    CompositionLocalProvider(LocalLaunchSnapshot provides graph.launchSnapshot) {
        MaterialTheme(colorScheme = colors) {
            val backStack = rememberNavBackStack(Route.Scaffold)
            NavDisplay(
                backStack = backStack,
                entryDecorators = listOf(rememberSaveableStateHolderNavEntryDecorator()),
                entryProvider =
                    entryProvider {
                        entry<Route.Scaffold> {
                            val state by graph.scaffoldStore.state.collectAsStateWithLifecycle()
                            LaunchedEffect(graph.scaffoldStore) {
                                if (graph.scaffoldStore.state.value is ScaffoldState.Loading) {
                                    graph.scaffoldStore.load()
                                }
                            }
                            ScaffoldScreen(
                                state = state,
                                syncEnvironmentName = graph.syncEnvironmentName
                            )
                        }
                    }
            )
        }
    }
}
