package com.memrynote.app.app

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.LocalWebFetch
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.calmSpec

@Composable
fun AppRoot(graph: AppGraph) {
    LaunchedEffect(graph.authStartup) {
        graph.appFlow.start()
        graph.authStartup.begin()
    }
    val secureStoreNotice by graph.shell.secureStoreNotice.collectAsStateWithLifecycle()
    CompositionLocalProvider(
        LocalLaunchSnapshot provides graph.launchSnapshot,
        LocalWebFetch provides graph.webFetch
    ) {
        AppRootFrame(secureStoreNotice = secureStoreNotice) {
            AppContent(
                flow = graph.appFlow,
                startup = graph.authStartup,
                openVault = graph.openVault,
                device = graph.thisDevice
            )
        }
    }
}

@Composable
fun AppRootFrame(secureStoreNotice: UserFacingError?, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Column(
        modifier =
            modifier
                .fillMaxSize()
                .background(Tokens.Canvas.background.color)
                .animateContentSize(calmSpec(Tokens.Motion.NORMAL))
    ) {
        if (secureStoreNotice != null) {
            Box(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .windowInsetsPadding(WindowInsets.statusBars)
                        .padding(
                            start = Tokens.Space.inset,
                            end = Tokens.Space.inset,
                            top = Tokens.Space.small
                        )
                        .testTag("root.secureStoreNotice")
            ) {
                ErrorNotice(error = secureStoreNotice, code = null)
            }
        }
        Box(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .then(
                        if (secureStoreNotice != null) {
                            Modifier.consumeWindowInsets(WindowInsets.statusBars)
                        } else {
                            Modifier
                        }
                    )
        ) {
            content()
        }
    }
}
