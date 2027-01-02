package com.memrynote.app.features.unlock

import android.content.ClipboardManager
import android.content.Context
import androidx.camera.compose.CameraXViewfinder
import androidx.camera.core.SurfaceRequest
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemryTextField
import com.memrynote.app.design.OrDivider
import com.memrynote.app.design.Tokens
import com.memrynote.app.seams.CameraInterruption

private val VIEWFINDER_MAX_SIZE = 280.dp
private const val CODE_MIN_LINES = 3
private const val CODE_MAX_LINES = 6

@Composable
internal fun LinkHeader() {
    Column(
        modifier = Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Text(
            text = stringResource(R.string.unlock_link_title),
            style = Tokens.Typography.screenTitle.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.semantics { heading() }
        )
        Text(
            text = stringResource(R.string.unlock_link_detail),
            style = Tokens.Typography.body.style,
            color = Tokens.Text.secondary.color
        )
        Text(
            text = stringResource(R.string.unlock_link_plan_note),
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color
        )
    }
}

@Composable
internal fun CameraSection(
    phase: LinkPhase,
    surfaceRequest: SurfaceRequest?,
    interruption: CameraInterruption?,
    onScanCamera: () -> Unit,
    onStopScanning: () -> Unit
) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
    ) {
        when (phase) {
            LinkPhase.SCANNING -> {
                if (surfaceRequest != null) {
                    QrViewfinder(surfaceRequest = surfaceRequest)
                }
                val prompt =
                    when (interruption) {
                        null -> stringResource(R.string.unlock_link_scanning_prompt)

                        CameraInterruption.SHARED_SCREEN ->
                            stringResource(R.string.unlock_link_interrupted_shared_screen)

                        CameraInterruption.IN_USE ->
                            stringResource(R.string.unlock_link_interrupted_in_use)
                    }
                val promptModifier =
                    if (interruption != null) {
                        Modifier.semantics { liveRegion = LiveRegionMode.Polite }
                    } else {
                        Modifier
                    }
                ProgressRow(
                    label = prompt,
                    modifier = promptModifier.testTag("unlock.link.scanningStatus")
                )
                MemryButton(
                    kind = MemryButtonKind.SECONDARY,
                    onClick = onStopScanning,
                    modifier = Modifier.testTag("unlock.link.stopScanning")
                ) {
                    Text(text = stringResource(R.string.unlock_link_stop_scanning))
                }
            }

            LinkPhase.SUBMITTING -> {
                ProgressRow(
                    label = stringResource(R.string.unlock_link_checking_code),
                    modifier = Modifier.testTag("unlock.link.submitting")
                )
            }

            LinkPhase.IDLE,
            LinkPhase.FAILED,
            LinkPhase.CONFIRMING,
            LinkPhase.FINALIZING,
            LinkPhase.EXPIRED,
            LinkPhase.LINKED,
            LinkPhase.ALREADY_LINKED -> {
                MemryButton(
                    kind = MemryButtonKind.PRIMARY,
                    onClick = onScanCamera,
                    modifier = Modifier.testTag("unlock.link.scan")
                ) {
                    Text(text = stringResource(R.string.unlock_link_scan_action))
                }
            }
        }
    }
}

@Composable
private fun QrViewfinder(surfaceRequest: SurfaceRequest) {
    val description = stringResource(R.string.unlock_link_viewfinder_a11y)
    Box(
        modifier = Modifier.fillMaxWidth(),
        contentAlignment = Alignment.Center
    ) {
        Box(
            modifier =
                Modifier
                    .widthIn(max = VIEWFINDER_MAX_SIZE)
                    .fillMaxWidth()
                    .aspectRatio(1f)
                    .clip(RoundedCornerShape(Tokens.Radius.card))
                    .background(Tokens.Canvas.surface.color)
                    .semantics { contentDescription = description }
                    .testTag("unlock.link.viewfinder")
        ) {
            CameraXViewfinder(
                surfaceRequest = surfaceRequest,
                modifier = Modifier.fillMaxSize()
            )
        }
    }
}

@Suppress("LongParameterList")
@Composable
internal fun ManualCodeSection(
    typedPayload: String,
    isWorking: Boolean,
    canSubmitTypedPayload: Boolean,
    onTypedPayloadChange: (String) -> Unit,
    onSubmitTyped: () -> Unit,
    onPasteAndSubmit: (String) -> Unit
) {
    val context = LocalContext.current

    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
    ) {
        OrDivider()
        Text(
            text = stringResource(R.string.unlock_link_manual_instruction),
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color
        )
        ManualCodeField(
            typedPayload = typedPayload,
            isWorking = isWorking,
            canSubmitTypedPayload = canSubmitTypedPayload,
            onTypedPayloadChange = onTypedPayloadChange,
            onSubmitTyped = onSubmitTyped
        )
        MemryButton(
            kind = MemryButtonKind.SECONDARY,
            onClick = {
                val pasted = readClipboardText(context)
                if (!pasted.isNullOrEmpty()) {
                    onPasteAndSubmit(pasted)
                }
            },
            enabled = !isWorking,
            modifier = Modifier.testTag("unlock.link.paste")
        ) {
            Icon(imageVector = MemryIcons.paste, contentDescription = null)
            Spacer(modifier = Modifier.width(Tokens.Space.small))
            Text(text = stringResource(R.string.unlock_link_paste))
        }
        MemryButton(
            kind = MemryButtonKind.PRIMARY,
            onClick = onSubmitTyped,
            enabled = canSubmitTypedPayload,
            modifier = Modifier.testTag("unlock.link.continue")
        ) {
            Text(text = stringResource(R.string.unlock_link_continue))
        }
    }
}

@Composable
private fun ManualCodeField(
    typedPayload: String,
    isWorking: Boolean,
    canSubmitTypedPayload: Boolean,
    onTypedPayloadChange: (String) -> Unit,
    onSubmitTyped: () -> Unit
) {
    val label = stringResource(R.string.unlock_link_code_label)
    val hint = stringResource(R.string.unlock_link_code_hint)
    MemryTextField(
        value = typedPayload,
        onValueChange = onTypedPayloadChange,
        label = label,
        modifier =
            Modifier
                .semantics {
                    contentDescription = label
                    stateDescription = hint
                }
                .testTag("unlock.link.codeField"),
        enabled = !isWorking,
        singleLine = false,
        minLines = CODE_MIN_LINES,
        maxLines = CODE_MAX_LINES,
        textStyle = Tokens.Typography.recoveryMaterial.style,
        visualTransformation = VisualTransformation.None,
        keyboardOptions =
            KeyboardOptions(
                keyboardType = KeyboardType.Password,
                autoCorrectEnabled = false,
                capitalization = KeyboardCapitalization.None,
                imeAction = ImeAction.Done
            ),
        keyboardActions =
            KeyboardActions(
                onDone = {
                    if (canSubmitTypedPayload) onSubmitTyped()
                }
            )
    )
}

private fun readClipboardText(context: Context): String? {
    val clip = context.getSystemService(ClipboardManager::class.java)?.primaryClip
    return if (clip != null && clip.itemCount > 0) {
        clip.getItemAt(0).coerceToText(context)?.toString()
    } else {
        null
    }
}
