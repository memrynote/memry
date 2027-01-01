package com.memrynote.app.features.unlock

import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.NoticeScreen
import com.memrynote.app.features.auth.LaunchScreen
import com.memrynote.app.features.unlock.CloudResetStore.Step
import kotlinx.coroutines.launch

private fun CloudResetStore.shownFor(vaults: UnlockPhase.Vaults): Boolean {
    val localNotice = step == Step.WAITING || step == Step.DELETING || step == Step.CANCELED
    return visible && (vaults.allowsSync || localNotice)
}

@Composable
fun UnlockGate(
    flow: UnlockFlow,
    unlocked: @Composable (allowsSync: Boolean, gateState: EncryptionGateState, onRequestGate: () -> Unit) -> Unit,
    modifier: Modifier = Modifier
) {
    val phase by flow.phase.collectAsStateWithLifecycle()
    val notice = flow.resetNotice
    val vaults = phase as? UnlockPhase.Vaults
    LifecycleResumeEffect(vaults?.allowsSync, notice) {
        if (vaults != null && notice != null && !notice.shownFor(vaults)) {
            notice.checkStatus(CloudResetStore.Check.VAULTS)
        }
        onPauseOrDispose {}
    }
    if (vaults != null && notice != null && notice.shownFor(vaults)) {
        CloudResetScreen(notice, onLink = null)
        return
    }
    if (vaults?.gateState is EncryptionGateState.Held) {
        val recovery = vaults.gateState is EncryptionGateState.RecoveryRequired
        val scope = rememberCoroutineScope()
        NoticeScreen(
            icon = MemryIcons.warning,
            title = stringResource(if (recovery) R.string.cloud_reset_progress else R.string.vaults_offline_title),
            detail = stringResource(
                if (recovery) R.string.cloud_reset_cancel_error else R.string.unlock_setup_failed_fallback_detail
            ),
            modifier = modifier
        ) {
            MemryButton(
                kind = MemryButtonKind.PRIMARY,
                onClick = { scope.launch { flow.gate.refreshIfNeeded(force = true) } }
            ) {
                Text(stringResource(R.string.vaults_try_again))
            }
        }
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
