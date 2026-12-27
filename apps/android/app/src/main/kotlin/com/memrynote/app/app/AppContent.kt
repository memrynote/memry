package com.memrynote.app.app

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.core.ThisDevice
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.NoticeScreen
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.calmSpec
import com.memrynote.app.features.auth.AuthPhase
import com.memrynote.app.features.auth.AuthStartup
import com.memrynote.app.features.auth.LaunchScreen
import com.memrynote.app.features.auth.SignInScreen
import com.memrynote.app.features.auth.SignInStore
import com.memrynote.app.features.onboarding.StartChoiceScreen
import com.memrynote.app.features.onboarding.WelcomeScreen
import com.memrynote.app.features.unlock.UnlockFlow
import com.memrynote.app.features.unlock.UnlockGate
import com.memrynote.app.features.vaults.VaultListScreen
import com.memrynote.app.features.vaults.VaultSelectionStore
import com.memrynote.core.AuthState
import kotlinx.coroutines.flow.StateFlow

private enum class RootSlot {
    STARTING,
    UNAVAILABLE,
    REGISTERED,
    EXPIRED_VAULT,
    WELCOME,
    CHOICE,
    SIGN_IN,
    LOCAL_VAULT
}

@Composable
fun AppContent(
    flow: AppFlow,
    startup: AuthStartup,
    openVault: StateFlow<VaultGraph?>,
    device: ThisDevice,
    modifier: Modifier = Modifier
) {
    val authPhase by startup.phase.collectAsStateWithLifecycle()
    val unlockFlow by startup.unlock.collectAsStateWithLifecycle()
    val openVaultGraph by openVault.collectAsStateWithLifecycle()
    val welcomeSeen by flow.welcomeSeen.collectAsStateWithLifecycle()
    val wantsSignIn by flow.wantsSignIn.collectAsStateWithLifecycle()
    val localVaultId by flow.localVaultId.collectAsStateWithLifecycle()
    val accountVaults by flow.accountVaults.collectAsStateWithLifecycle()
    val localVaults by flow.localVaults.collectAsStateWithLifecycle()
    val reconnecting by flow.reconnecting.collectAsStateWithLifecycle()
    val plansRequested by flow.plansRequested.collectAsStateWithLifecycle()

    val calmFloat = calmSpec<Float>(Tokens.Motion.NORMAL)

    when (val phase = authPhase) {
        AuthPhase.Starting -> LaunchScreen(modifier = modifier)

        is AuthPhase.Unavailable -> {
            NoticeScreen(
                icon = MemryIcons.warning,
                title = phase.error.title,
                detail =
                    phase.error.guidance
                        ?: stringResource(R.string.auth_unavailable_fallback_guidance, device.noun),
                modifier = modifier.testTag("auth.unavailable"),
                actions = {}
            )
        }

        is AuthPhase.Ready -> {
            ReadyContent(
                signIn = phase.signIn,
                unlockFlow = unlockFlow,
                openVaultGraph = openVaultGraph,
                device = device,
                welcomeSeen = welcomeSeen,
                wantsSignIn = wantsSignIn,
                localVaultId = localVaultId,
                accountVaults = accountVaults,
                localVaults = localVaults,
                reconnecting = reconnecting,
                plansRequested = plansRequested,
                flow = flow,
                calmSpec = calmFloat,
                modifier = modifier
            )
        }
    }
}

@Suppress("LongParameterList")
@Composable
private fun ReadyContent(
    signIn: SignInStore,
    unlockFlow: UnlockFlow?,
    openVaultGraph: VaultGraph?,
    device: ThisDevice,
    welcomeSeen: Boolean,
    wantsSignIn: Boolean,
    localVaultId: String?,
    accountVaults: VaultSelectionStore?,
    localVaults: VaultSelectionStore?,
    reconnecting: Boolean,
    plansRequested: Boolean,
    flow: AppFlow,
    calmSpec: androidx.compose.animation.core.FiniteAnimationSpec<Float>,
    modifier: Modifier
) {
    val authState by signIn.state.collectAsStateWithLifecycle()
    val rootState by signIn.rootState.collectAsStateWithLifecycle()
    val accountVaultsPhase = accountVaults?.phase?.collectAsStateWithLifecycle()?.value
    val visibleAccountVaults = AppFlow.shownVaults(accountVaults, accountVaultsPhase, rootState)

    val entryRoute =
        EntryRoute.decide(
            state = authState,
            welcomeSeen = welcomeSeen,
            wantsSignIn = wantsSignIn,
            localVaultId = localVaultId
        )
    val slot = resolveRootSlot(rootState, visibleAccountVaults, entryRoute)

    AnimatedContent(
        targetState = slot,
        transitionSpec = { fadeIn(calmSpec) togetherWith fadeOut(calmSpec) },
        modifier = modifier,
        label = "app-root-slot"
    ) { currentSlot ->
        ReadySlotContent(
            currentSlot = currentSlot,
            signIn = signIn,
            unlockFlow = unlockFlow,
            openVaultGraph = openVaultGraph,
            device = device,
            entryRoute = entryRoute,
            localVaultId = localVaultId,
            accountVaults = accountVaults,
            visibleAccountVaults = visibleAccountVaults,
            localVaults = localVaults,
            flow = flow
        )
    }

    if (reconnecting && visibleAccountVaults != null) {
        ReconnectSignInDialog(
            store = signIn,
            deviceNoun = device.noun,
            onDismiss = { flow.dismissReconnect(signIn) }
        )
    }

    if (plansRequested) {
        PlansNoticeSheet(onDismiss = flow::dismissPlans)
    }
}

private fun resolveRootSlot(
    rootState: AuthState,
    visibleAccountVaults: VaultSelectionStore?,
    entryRoute: EntryRoute
): RootSlot = when {
    rootState is AuthState.Registered -> RootSlot.REGISTERED

    visibleAccountVaults != null -> RootSlot.EXPIRED_VAULT

    else ->
        when (entryRoute) {
            EntryRoute.Welcome -> RootSlot.WELCOME
            EntryRoute.Choice -> RootSlot.CHOICE
            is EntryRoute.SignIn -> RootSlot.SIGN_IN
            is EntryRoute.Local -> RootSlot.LOCAL_VAULT
        }
}

@Suppress("LongParameterList")
@Composable
private fun ReadySlotContent(
    currentSlot: RootSlot,
    signIn: SignInStore,
    unlockFlow: UnlockFlow?,
    openVaultGraph: VaultGraph?,
    device: ThisDevice,
    entryRoute: EntryRoute,
    localVaultId: String?,
    accountVaults: VaultSelectionStore?,
    visibleAccountVaults: VaultSelectionStore?,
    localVaults: VaultSelectionStore?,
    flow: AppFlow
) {
    when (currentSlot) {
        RootSlot.STARTING,
        RootSlot.UNAVAILABLE -> LaunchScreen()

        RootSlot.REGISTERED ->
            RegisteredSlot(
                unlockFlow = unlockFlow,
                accountVaults = accountVaults,
                openVaultGraph = openVaultGraph,
                deviceNoun = device.noun,
                onSeePlans = flow::requestPlans
            )

        RootSlot.EXPIRED_VAULT ->
            ExpiredVaultSlot(
                visibleAccountVaults = visibleAccountVaults,
                openVaultGraph = openVaultGraph,
                deviceNoun = device.noun,
                onReconnect = flow::openReconnect,
                onSeePlans = flow::requestPlans
            )

        RootSlot.WELCOME ->
            WelcomeScreen(
                device = device,
                onFinish = flow::finishWelcome,
                onSignIn = flow::signInFromWelcome,
                onTracked = flow::trackOnboardingStarted
            )

        RootSlot.CHOICE ->
            StartChoiceScreen(
                device = device,
                onLocal = flow::startLocal,
                onSync = flow::startSync
            )

        RootSlot.SIGN_IN -> {
            val canGoBack = (entryRoute as? EntryRoute.SignIn)?.canGoBack == true
            BoundSignInScreen(
                store = signIn,
                deviceNoun = device.noun,
                onBack = if (canGoBack) flow::cancelSignIn else null
            )
        }

        RootSlot.LOCAL_VAULT ->
            LocalVaultSlot(
                localVaultId = localVaultId,
                localVaults = localVaults,
                openVaultGraph = openVaultGraph,
                deviceNoun = device.noun,
                onEnsureLocalVaults = flow::ensureLocalVaults,
                onSeePlans = flow::requestPlans
            )
    }
}

@Composable
private fun RegisteredSlot(
    unlockFlow: UnlockFlow?,
    accountVaults: VaultSelectionStore?,
    openVaultGraph: VaultGraph?,
    deviceNoun: String,
    onSeePlans: () -> Unit
) {
    if (unlockFlow == null) {
        LaunchScreen()
        return
    }
    UnlockGate(
        flow = unlockFlow,
        deviceNoun = deviceNoun,
        unlocked = { _, gateState, onRequestGate ->
            if (accountVaults != null) {
                VaultListScreen(
                    store = accountVaults,
                    openVaultGraph = openVaultGraph,
                    deviceNoun = deviceNoun,
                    gateState = gateState,
                    onRequestGate = onRequestGate,
                    onSeePlans = onSeePlans
                )
            } else {
                LaunchScreen()
            }
        }
    )
}

@Composable
private fun ExpiredVaultSlot(
    visibleAccountVaults: VaultSelectionStore?,
    openVaultGraph: VaultGraph?,
    deviceNoun: String,
    onReconnect: () -> Unit,
    onSeePlans: () -> Unit
) {
    if (visibleAccountVaults != null) {
        VaultListScreen(
            store = visibleAccountVaults,
            openVaultGraph = openVaultGraph,
            deviceNoun = deviceNoun,
            onReconnect = onReconnect,
            onSeePlans = onSeePlans
        )
    } else {
        LaunchScreen()
    }
}

@Suppress("LongParameterList")
@Composable
private fun LocalVaultSlot(
    localVaultId: String?,
    localVaults: VaultSelectionStore?,
    openVaultGraph: VaultGraph?,
    deviceNoun: String,
    onEnsureLocalVaults: () -> Unit,
    onSeePlans: () -> Unit
) {
    LaunchedEffect(localVaultId) {
        onEnsureLocalVaults()
    }
    if (localVaults != null) {
        VaultListScreen(
            store = localVaults,
            openVaultGraph = openVaultGraph,
            deviceNoun = deviceNoun,
            onSeePlans = onSeePlans
        )
    } else {
        LaunchScreen()
    }
}

@Composable
private fun BoundSignInScreen(store: SignInStore, deviceNoun: String, onBack: (() -> Unit)?) {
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
        onBack = onBack
    )
}

@Composable
private fun ReconnectSignInDialog(store: SignInStore, deviceNoun: String, onDismiss: () -> Unit) {
    val runningAction by store.runningAction.collectAsStateWithLifecycle()
    val canDismiss = runningAction == null
    Dialog(
        onDismissRequest = { if (canDismiss) onDismiss() },
        properties =
            DialogProperties(
                dismissOnBackPress = canDismiss,
                dismissOnClickOutside = false,
                usePlatformDefaultWidth = false
            )
    ) {
        BoundSignInScreen(
            store = store,
            deviceNoun = deviceNoun,
            onBack = { if (canDismiss) onDismiss() }
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PlansNoticeSheet(onDismiss: () -> Unit) {
    MemrySheet(
        onDismissRequest = onDismiss,
        title = stringResource(R.string.vaults_plans_sheet_title),
        skipPartiallyExpanded = true
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.inset)
                    .testTag("vaults.plansSheet"),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.section)
        ) {
            Text(
                text = stringResource(R.string.vaults_plans_sheet_detail),
                style = Tokens.Typography.body.style,
                color = Tokens.Text.secondary.color
            )
            MemryButton(
                kind = MemryButtonKind.PRIMARY,
                onClick = onDismiss,
                modifier = Modifier.testTag("vaults.plansSheet.done")
            ) {
                Text(text = stringResource(R.string.vaults_plans_sheet_done))
            }
        }
    }
}
