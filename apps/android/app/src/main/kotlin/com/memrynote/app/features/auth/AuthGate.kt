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
import com.memrynote.app.features.unlock.EncryptionGateState
import com.memrynote.app.features.unlock.UnlockFlow
import com.memrynote.app.features.unlock.UnlockGate
import com.memrynote.core.AuthState

@Composable
fun AuthGate(
    startup: AuthStartup,
    modifier: Modifier = Modifier,
    onBack: (() -> Unit)? = null,
    unlocked: @Composable (allowsSync: Boolean, gateState: EncryptionGateState, onRequestGate: () -> Unit) -> Unit =
        { _, _, _ -> }
) {
    val phase by startup.phase.collectAsStateWithLifecycle()
    val unlockFlow by startup.unlock.collectAsStateWithLifecycle()
    AuthPhaseContent(
        phase = phase,
        modifier = modifier,
        onBack = onBack,
        unlockFlow = unlockFlow,
        unlocked = unlocked
    )
}

@Composable
internal fun AuthPhaseContent(
    phase: AuthPhase,
    modifier: Modifier = Modifier,
    onBack: (() -> Unit)? = null,
    unlockFlow: UnlockFlow? = null,
    unlocked: @Composable (allowsSync: Boolean, gateState: EncryptionGateState, onRequestGate: () -> Unit) -> Unit =
        { _, _, _ -> }
) {
    when (phase) {
        AuthPhase.Starting -> LaunchScreen(modifier = modifier)

        is AuthPhase.Unavailable -> {
            NoticeScreen(
                icon = MemryIcons.warning,
                title = phase.error.title,
                detail =
                    phase.error.guidance
                        ?: stringResource(R.string.auth_unavailable_fallback_guidance),
                modifier = modifier.testTag("auth.unavailable"),
                actions = {}
            )
        }

        is AuthPhase.Private -> PrivateStatus(phase, modifier)

        is AuthPhase.Ready -> {
            val store = phase.signIn
            val state by store.state.collectAsStateWithLifecycle()
            if (state is AuthState.Registered && unlockFlow != null) {
                UnlockGate(
                    flow = unlockFlow,
                    unlocked = unlocked,
                    modifier = modifier
                )
            } else {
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
}

@Composable
internal fun PrivateStatus(phase: AuthPhase.Private, modifier: Modifier) {
    NoticeScreen(
        icon = MemryIcons.warning,
        title = phase.server.origin,
        detail = phase.account?.let { SignInStep.of(it.state).title.asString() }
            ?: stringResource(R.string.auth_unavailable_fallback_guidance),
        modifier = modifier,
        actions = {}
    )
}
