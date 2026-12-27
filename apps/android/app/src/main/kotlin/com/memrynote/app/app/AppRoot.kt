package com.memrynote.app.app

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.runtime.rememberNavBackStack
import androidx.navigation3.runtime.rememberSaveableStateHolderNavEntryDecorator
import androidx.navigation3.ui.NavDisplay
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.NoticeScreen
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.auth.AuthGate
import com.memrynote.app.features.unlock.EncryptionGateNotice
import com.memrynote.app.features.unlock.EncryptionGateState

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
                            deviceNoun = graph.thisDevice.noun,
                            unlocked = { allowsSync, gateState, onRequestGate ->
                                PostGateVaultPlaceholder(
                                    allowsSync = allowsSync,
                                    gateState = gateState,
                                    deviceNoun = graph.thisDevice.noun,
                                    onRequestGate = onRequestGate
                                )
                            }
                        )
                    }
                }
        )
    }
}

@Composable
private fun PostGateVaultPlaceholder(
    allowsSync: Boolean,
    gateState: EncryptionGateState,
    deviceNoun: String,
    onRequestGate: () -> Unit
) {
    if (allowsSync) {
        NoticeScreen(
            icon = MemryIcons.checkCircle,
            title = stringResource(R.string.unlock_ready_title, deviceNoun),
            detail = stringResource(R.string.unlock_ready_detail, deviceNoun),
            modifier = Modifier.testTag("unlock.ready"),
            actions = {}
        )
    } else {
        Column(
            modifier =
                Modifier
                    .fillMaxSize()
                    .background(Tokens.Canvas.background.color)
                    .windowInsetsPadding(WindowInsets.safeDrawing)
                    .testTag("unlock.localOnly")
        ) {
            EncryptionGateNotice(
                state = gateState,
                onAction = onRequestGate
            )
            NoticeScreen(
                icon = MemryIcons.folder,
                title = stringResource(R.string.unlock_local_only_title, deviceNoun),
                detail = stringResource(R.string.unlock_local_only_detail),
                modifier = Modifier.weight(1f),
                actions = {}
            )
        }
    }
}
