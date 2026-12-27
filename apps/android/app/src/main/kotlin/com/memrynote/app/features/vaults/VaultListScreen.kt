package com.memrynote.app.features.vaults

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
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.app.VaultGraph
import com.memrynote.app.app.shell.ShellDestination
import com.memrynote.app.app.shell.VaultShell
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.sync.AttachmentRefusalHost
import com.memrynote.app.features.sync.VaultFillContainer
import com.memrynote.app.features.sync.VaultFillStore
import com.memrynote.app.features.unlock.EncryptionGateNotice
import com.memrynote.app.features.unlock.EncryptionGateState
import com.memrynote.core.BillingStatus
import com.memrynote.core.VaultSummary

data class VaultListUiState(
    val phase: VaultSelectionPhase,
    val isSwitchable: Boolean,
    val registryNotice: UserFacingError?,
    val isRecheckingRegistry: Boolean,
    val removedVault: VaultSummary?,
    val localPrompt: LocalVaultPrompt?,
    val isMergingLocalVault: Boolean,
    val canAskAboutLocalVault: Boolean
)

data class VaultListActions(
    val onSelect: (VaultSummary) -> Unit,
    val onChooseAgain: () -> Unit,
    val onRecheckRegistry: () -> Unit,
    val onDismissRemovedVault: () -> Unit,
    val onMergeLocalVault: (LocalVaultPrompt) -> Unit,
    val onKeepLocalVault: () -> Unit,
    val onAskAboutLocalVault: () -> Unit,
    val onDismissLocalPrompt: () -> Unit,
    val onSeePlans: () -> Unit,
    val onRequestGate: (() -> Unit)? = null,
    val onReconnect: (() -> Unit)? = null
)

@Suppress("LongParameterList")
@Composable
fun VaultListScreen(
    store: VaultSelectionStore,
    openVaultGraph: VaultGraph?,
    deviceNoun: String,
    modifier: Modifier = Modifier,
    gateState: EncryptionGateState? = null,
    onRequestGate: (() -> Unit)? = null,
    onReconnect: (() -> Unit)? = null,
    onSeePlans: () -> Unit = {},
    opened: (@Composable (VaultGraph) -> Unit)? = null
) {
    val phase by store.phase.collectAsStateWithLifecycle()
    val isSwitchable by store.isSwitchable.collectAsStateWithLifecycle()
    val registryNotice by store.registryNotice.collectAsStateWithLifecycle()
    val isRecheckingRegistry by store.isRecheckingRegistry.collectAsStateWithLifecycle()
    val removedVault by store.removedVault.collectAsStateWithLifecycle()
    val localPrompt by store.localPrompt.collectAsStateWithLifecycle()
    val isMergingLocalVault by store.isMergingLocalVault.collectAsStateWithLifecycle()
    val canAskAboutLocalVault by store.canAskAboutLocalVault.collectAsStateWithLifecycle()

    var promptBilling by remember { mutableStateOf<BillingStatus?>(null) }

    LaunchedEffect(store) {
        store.ensureLoaded()
    }

    LaunchedEffect(localPrompt?.id) {
        promptBilling = if (localPrompt != null) store.fetchBillingForPrompt() else null
    }

    val state =
        VaultListUiState(
            phase = phase,
            isSwitchable = isSwitchable,
            registryNotice = registryNotice,
            isRecheckingRegistry = isRecheckingRegistry,
            removedVault = removedVault,
            localPrompt = localPrompt,
            isMergingLocalVault = isMergingLocalVault,
            canAskAboutLocalVault = canAskAboutLocalVault
        )
    val actions =
        VaultListActions(
            onSelect = store::selectVault,
            onChooseAgain = store::requestChooseAgain,
            onRecheckRegistry = store::requestRegistryRecheck,
            onDismissRemovedVault = store::dismissRemovedVaultNotice,
            onMergeLocalVault = store::requestMergeLocalVault,
            onKeepLocalVault = store::keepLocalVault,
            onAskAboutLocalVault = store::requestAskAboutLocalVault,
            onDismissLocalPrompt = store::dismissLocalPrompt,
            onSeePlans = onSeePlans,
            onRequestGate = onRequestGate,
            onReconnect = onReconnect
        )

    VaultListContent(
        state = state,
        actions = actions,
        openVaultGraph = openVaultGraph,
        deviceNoun = deviceNoun,
        gateState = gateState,
        promptBilling = promptBilling,
        modifier = modifier,
        opened = opened
    )
}

@Suppress("LongParameterList")
@Composable
fun VaultListContent(
    state: VaultListUiState,
    actions: VaultListActions,
    openVaultGraph: VaultGraph?,
    deviceNoun: String,
    modifier: Modifier = Modifier,
    gateState: EncryptionGateState? = null,
    promptBilling: BillingStatus? = null,
    opened: (@Composable (VaultGraph) -> Unit)? = null
) {
    val phase = state.phase
    if (phase is VaultSelectionPhase.Opened && openVaultGraph != null) {
        OpenedVaultContainer(
            graph = openVaultGraph,
            state = state,
            actions = actions,
            deviceNoun = deviceNoun,
            gateState = gateState,
            promptBilling = promptBilling,
            modifier = modifier,
            opened = opened
        )
    } else {
        VaultSelectionContent(
            state = state,
            actions = actions,
            deviceNoun = deviceNoun,
            modifier = modifier
        )
    }
}

@Suppress("LongParameterList")
@Composable
private fun OpenedVaultContainer(
    graph: VaultGraph,
    state: VaultListUiState,
    actions: VaultListActions,
    deviceNoun: String,
    gateState: EncryptionGateState?,
    promptBilling: BillingStatus?,
    modifier: Modifier,
    opened: (@Composable (VaultGraph) -> Unit)?
) {
    val hasBanners = hasOpenedVaultBanners(state, actions, gateState)
    val switchVault = if (state.isSwitchable && actions.onReconnect == null) actions.onChooseAgain else null
    Column(
        modifier =
            modifier
                .fillMaxSize()
                .background(Tokens.Canvas.background.color)
                .testTag("vaults.opened")
    ) {
        if (hasBanners) {
            Column(modifier = Modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.statusBars)) {
                OpenedVaultBanners(state = state, actions = actions, deviceNoun = deviceNoun, gateState = gateState)
            }
        }
        Box(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .then(if (hasBanners) Modifier.consumeWindowInsets(WindowInsets.statusBars) else Modifier)
        ) {
            val registryOutage = state.registryNotice?.let(VaultFillStore::isTransientOutage) == true
            val activeFill = if (actions.onReconnect == null) graph.fill else null
            VaultFillContainer(
                fill = activeFill,
                registryOutage = registryOutage,
                topStatusBarPadding = !hasBanners
            ) {
                if (opened != null) {
                    opened(graph)
                } else {
                    VaultShell(graph = graph, deviceNoun = deviceNoun, switchVault = switchVault)
                }
            }
        }
    }
    OpenedVaultOverlays(
        graph = graph,
        state = state,
        actions = actions,
        deviceNoun = deviceNoun,
        promptBilling = promptBilling
    )
}

@Composable
private fun OpenedVaultOverlays(
    graph: VaultGraph,
    state: VaultListUiState,
    actions: VaultListActions,
    deviceNoun: String,
    promptBilling: BillingStatus?
) {
    AttachmentRefusalHost(
        refusals = graph.app.attachmentRefusals,
        vaultId = graph.vaultId,
        deviceNoun = deviceNoun,
        onOpenNote = { noteId ->
            if (graph.navigator.canOpen(ShellDestination.NOTE)) {
                graph.navigator.openNote(noteId)
            }
        },
        onFreeUpSpace = actions.onSeePlans
    )
    state.localPrompt?.let { prompt ->
        LocalVaultPromptSheet(
            prompt = prompt,
            billing = promptBilling,
            isMerging = state.isMergingLocalVault,
            deviceNoun = deviceNoun,
            onMerge = { actions.onMergeLocalVault(prompt) },
            onKeep = actions.onKeepLocalVault,
            onSeePlans = actions.onSeePlans,
            onDismiss = actions.onDismissLocalPrompt
        )
    }
}

private fun hasOpenedVaultBanners(
    state: VaultListUiState,
    actions: VaultListActions,
    gateState: EncryptionGateState?
): Boolean = (gateState != null && gateState.isPending && actions.onRequestGate != null) ||
    state.removedVault != null ||
    actions.onReconnect != null ||
    state.registryNotice != null

@Composable
private fun OpenedVaultBanners(
    state: VaultListUiState,
    actions: VaultListActions,
    deviceNoun: String,
    gateState: EncryptionGateState?
) {
    if (gateState != null && gateState.isPending && actions.onRequestGate != null) {
        EncryptionGateNotice(state = gateState, onAction = actions.onRequestGate)
    }
    if (state.removedVault != null) {
        RemovedVaultBanner(
            deviceNoun = deviceNoun,
            onDismiss = actions.onDismissRemovedVault,
            modifier =
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.inset)
        )
    }
    if (actions.onReconnect != null) {
        SessionExpiredBanner(onReconnect = actions.onReconnect)
    } else if (state.registryNotice != null) {
        RegistryNoticeBanner(
            error = state.registryNotice,
            isRechecking = state.isRecheckingRegistry,
            onRecheck = actions.onRecheckRegistry
        )
    }
}
