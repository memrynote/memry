package com.memrynote.app.features.unlock

import androidx.activity.compose.BackHandler
import androidx.camera.core.SurfaceRequest
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.app.SecureWindow
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.NoticeScreen
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.measuredColumn
import com.memrynote.app.seams.CameraInterruption
import kotlinx.coroutines.launch

@Composable
fun QrLinkRoute(store: DeviceLinkingStore, deviceNoun: String, onUsePhrase: () -> Unit, modifier: Modifier = Modifier) {
    val phase by store.phase.collectAsStateWithLifecycle()
    val sasCode by store.sasCode.collectAsStateWithLifecycle()
    val minutesRemaining by store.minutesRemaining.collectAsStateWithLifecycle()
    val error by store.error.collectAsStateWithLifecycle()
    val surfaceRequest by store.surfaceRequest.collectAsStateWithLifecycle()
    val interruption by store.interruption.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()

    LaunchedEffect(store) {
        store.begin()
    }
    DisposableEffect(store) {
        onDispose {
            store.stopScanning()
        }
    }

    QrLinkScreen(
        phase = phase,
        sasCode = sasCode,
        minutesRemaining = minutesRemaining,
        typedPayload = store.typedPayload,
        isWorking = store.isWorking,
        canSubmitTypedPayload = store.canSubmitTypedPayload,
        error = error,
        visibleCode = store.visibleErrorCode(),
        surfaceRequest = surfaceRequest,
        interruption = interruption,
        deviceNoun = deviceNoun,
        onTypedPayloadChange = { store.typedPayload = it },
        onScanCamera = { scope.launch { store.scanWithCamera() } },
        onStopScanning = store::stopScanning,
        onSubmitTyped = { scope.launch { store.submitTypedPayload() } },
        onPasteAndSubmit = { pasted ->
            store.typedPayload = pasted
            scope.launch { store.submitTypedPayload() }
        },
        onStopConfirming = { scope.launch { store.stop() } },
        onStartAgain = { scope.launch { store.startOver() } },
        onUsePhrase = onUsePhrase,
        modifier = modifier
    )
}

@Suppress("LongParameterList")
@Composable
fun QrLinkScreen(
    phase: LinkPhase,
    sasCode: String?,
    minutesRemaining: Int?,
    typedPayload: String,
    isWorking: Boolean,
    canSubmitTypedPayload: Boolean,
    error: UserFacingError?,
    visibleCode: String?,
    surfaceRequest: SurfaceRequest?,
    interruption: CameraInterruption?,
    deviceNoun: String,
    onTypedPayloadChange: (String) -> Unit,
    onScanCamera: () -> Unit,
    onStopScanning: () -> Unit,
    onSubmitTyped: () -> Unit,
    onPasteAndSubmit: (String) -> Unit,
    onStopConfirming: () -> Unit,
    onStartAgain: () -> Unit,
    onUsePhrase: () -> Unit,
    modifier: Modifier = Modifier
) {
    SecureWindow()
    BackHandler(enabled = phase == LinkPhase.SCANNING, onBack = onStopScanning)

    when (phase) {
        LinkPhase.CONFIRMING,
        LinkPhase.EXPIRED,
        LinkPhase.LINKED ->
            SasConfirmScreen(
                phase = phase,
                sasCode = sasCode,
                minutesRemaining = minutesRemaining,
                error = error,
                visibleCode = visibleCode,
                deviceNoun = deviceNoun,
                onStop = onStopConfirming,
                onStartAgain = onStartAgain,
                modifier = modifier
            )

        LinkPhase.ALREADY_LINKED ->
            NoticeScreen(
                icon = MemryIcons.checkCircle,
                title = stringResource(R.string.unlock_link_already_linked_title, deviceNoun),
                detail = stringResource(R.string.unlock_link_already_linked_detail),
                modifier = modifier.testTag("unlock.link.alreadyLinked"),
                actions = {}
            )

        LinkPhase.IDLE,
        LinkPhase.SCANNING,
        LinkPhase.SUBMITTING,
        LinkPhase.FAILED ->
            QrScanContent(
                phase = phase,
                typedPayload = typedPayload,
                isWorking = isWorking,
                canSubmitTypedPayload = canSubmitTypedPayload,
                error = error,
                visibleCode = visibleCode,
                surfaceRequest = surfaceRequest,
                interruption = interruption,
                deviceNoun = deviceNoun,
                onTypedPayloadChange = onTypedPayloadChange,
                onScanCamera = onScanCamera,
                onStopScanning = onStopScanning,
                onSubmitTyped = onSubmitTyped,
                onPasteAndSubmit = onPasteAndSubmit,
                onUsePhrase = onUsePhrase,
                modifier = modifier
            )
    }
}

@Suppress("LongParameterList")
@Composable
private fun QrScanContent(
    phase: LinkPhase,
    typedPayload: String,
    isWorking: Boolean,
    canSubmitTypedPayload: Boolean,
    error: UserFacingError?,
    visibleCode: String?,
    surfaceRequest: SurfaceRequest?,
    interruption: CameraInterruption?,
    deviceNoun: String,
    onTypedPayloadChange: (String) -> Unit,
    onScanCamera: () -> Unit,
    onStopScanning: () -> Unit,
    onSubmitTyped: () -> Unit,
    onPasteAndSubmit: (String) -> Unit,
    onUsePhrase: () -> Unit,
    modifier: Modifier = Modifier
) {
    Scaffold(
        modifier = modifier.fillMaxSize().testTag("unlock.link"),
        containerColor = Tokens.Canvas.background.color,
        contentWindowInsets = WindowInsets.safeDrawing
    ) { innerPadding ->
        Box(
            modifier =
                Modifier
                    .fillMaxSize()
                    .padding(innerPadding)
                    .imePadding()
                    .verticalScroll(rememberScrollState())
        ) {
            Column(
                modifier =
                    Modifier
                        .measuredColumn(Tokens.Size.form)
                        .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.screenBlock),
                verticalArrangement = Arrangement.spacedBy(Tokens.Space.section)
            ) {
                LinkHeader(deviceNoun = deviceNoun)
                CameraSection(
                    phase = phase,
                    surfaceRequest = surfaceRequest,
                    interruption = interruption,
                    onScanCamera = onScanCamera,
                    onStopScanning = onStopScanning
                )
                ManualCodeSection(
                    typedPayload = typedPayload,
                    isWorking = isWorking,
                    canSubmitTypedPayload = canSubmitTypedPayload,
                    onTypedPayloadChange = onTypedPayloadChange,
                    onSubmitTyped = onSubmitTyped,
                    onPasteAndSubmit = onPasteAndSubmit
                )
                if (error != null) {
                    ErrorNotice(
                        error = error,
                        code = visibleCode,
                        modifier = Modifier.testTag("unlock.link.error")
                    )
                }
                MemryButton(
                    kind = MemryButtonKind.SECONDARY,
                    onClick = onUsePhrase,
                    enabled = !isWorking,
                    modifier = Modifier.testTag("unlock.link.usePhrase")
                ) {
                    Text(text = stringResource(R.string.unlock_link_use_phrase))
                }
            }
        }
    }
}
