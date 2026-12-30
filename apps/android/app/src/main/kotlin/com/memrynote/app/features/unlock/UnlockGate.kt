package com.memrynote.app.features.unlock

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.features.auth.LaunchScreen

@Composable
fun UnlockGate(
    flow: UnlockFlow,
    unlocked: @Composable (allowsSync: Boolean, gateState: EncryptionGateState, onRequestGate: () -> Unit) -> Unit,
    modifier: Modifier = Modifier
) {
    val phase by flow.phase.collectAsStateWithLifecycle()
    val notice = flow.resetNotice
    val synced = (phase as? UnlockPhase.Vaults)?.allowsSync == true
    LifecycleResumeEffect(synced, notice) {
        if (synced && notice?.visible == false) notice.checkStatus(notifyOnly = true)
        onPauseOrDispose {}
    }
    if (synced && notice?.visible == true) {
        CloudResetScreen(notice, onLink = null)
        return
    }
    UnlockPhaseContent(
        phase = phase,
        onSetupEstablished = flow.gate::markSetupCompleted,
        onSetupAlreadyConfigured = flow.gate::markAlreadyConfigured,
        onDismissGate = flow.gate::dismissSetupForSession,
        onRequestGate = flow.gate::requestGate,
        unlocked = unlocked,
        modifier = modifier
    )
}

@Suppress("LongParameterList")
@Composable
internal fun UnlockPhaseContent(
    phase: UnlockPhase,
    onSetupEstablished: () -> Unit,
    onSetupAlreadyConfigured: () -> Unit,
    onDismissGate: () -> Unit,
    onRequestGate: () -> Unit,
    unlocked: @Composable (allowsSync: Boolean, gateState: EncryptionGateState, onRequestGate: () -> Unit) -> Unit,
    modifier: Modifier = Modifier
) {
    when (phase) {
        UnlockPhase.Checking -> LaunchScreen(modifier = modifier)

        is UnlockPhase.Setup ->
            AccountSetupRoute(
                store = phase.store,
                onEstablished = onSetupEstablished,
                onAlreadyConfigured = onSetupAlreadyConfigured,
                onDismiss = onDismissGate,
                modifier = modifier
            )

        is UnlockPhase.Unlock ->
            UnlockRouteScreen(
                phrase = phase.phrase,
                link = phase.link,
                onDismiss = if (phase.canDismiss) onDismissGate else null,
                modifier = modifier
            )

        is UnlockPhase.Vaults ->
            unlocked(phase.allowsSync, phase.gateState, onRequestGate)
    }
}
