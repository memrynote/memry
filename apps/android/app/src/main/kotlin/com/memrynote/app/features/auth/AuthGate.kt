package com.memrynote.app.features.auth

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.NoticeScreen

@Composable
fun AuthGate(startup: AuthStartup, deviceNoun: String, modifier: Modifier = Modifier, onBack: (() -> Unit)? = null) {
    val phase by startup.phase.collectAsStateWithLifecycle()
    AuthPhaseContent(
        phase = phase,
        deviceNoun = deviceNoun,
        modifier = modifier,
        onBack = onBack
    )
}

@Composable
internal fun AuthPhaseContent(
    phase: AuthPhase,
    deviceNoun: String,
    modifier: Modifier = Modifier,
    onBack: (() -> Unit)? = null
) {
    when (phase) {
        AuthPhase.Starting -> LaunchScreen(modifier = modifier)

        is AuthPhase.Unavailable -> {
            NoticeScreen(
                icon = MemryIcons.warning,
                title = phase.error.title,
                detail =
                    phase.error.guidance
                        ?: stringResource(R.string.auth_unavailable_fallback_guidance, deviceNoun),
                modifier = modifier.testTag("auth.unavailable"),
                actions = {}
            )
        }

        is AuthPhase.Ready -> {
            val store = phase.signIn
            val state by store.state.collectAsStateWithLifecycle()
            val step by store.step.collectAsStateWithLifecycle()
            val runningAction by store.runningAction.collectAsStateWithLifecycle()
            val error by store.error.collectAsStateWithLifecycle()
            SignInScreen(
                step = step,
                email = store.email,
                code = store.code,
                runningAction = runningAction,
                error = error,
                visibleCode = store.visibleErrorCode(),
                isReconnecting = store.isReconnectingState(state),
                deviceNoun = deviceNoun,
                isEnabled = store::isEnabled,
                onEmail = { store.email = it },
                onCode = { store.code = it },
                onAction = { store.run(it) },
                modifier = modifier,
                onBack = onBack
            )
        }
    }
}
