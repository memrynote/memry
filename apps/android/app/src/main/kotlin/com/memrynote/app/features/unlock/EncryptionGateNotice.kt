package com.memrynote.app.features.unlock

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens

private const val ACCESSIBILITY_FONT_SCALE_THRESHOLD = 1.35f

@Composable
fun EncryptionGateNotice(state: EncryptionGateState, onAction: () -> Unit, modifier: Modifier = Modifier) {
    val kind = state.pendingKind ?: return
    val icon =
        when (kind) {
            GatePendingKind.SETUP -> MemryIcons.key
            GatePendingKind.UNLOCK -> MemryIcons.lockOpen
        }
    val title =
        when (kind) {
            GatePendingKind.SETUP -> stringResource(R.string.unlock_gate_setup_needed_title)
            GatePendingKind.UNLOCK -> stringResource(R.string.unlock_gate_unlock_needed_title)
        }
    val detail =
        when (kind) {
            GatePendingKind.SETUP -> stringResource(R.string.unlock_gate_setup_needed_detail)
            GatePendingKind.UNLOCK -> stringResource(R.string.unlock_gate_unlock_needed_detail)
        }
    val actionLabel =
        when (kind) {
            GatePendingKind.SETUP -> stringResource(R.string.unlock_gate_setup_needed_action)
            GatePendingKind.UNLOCK -> stringResource(R.string.unlock_gate_unlock_needed_action)
        }
    val stacked = LocalDensity.current.fontScale >= ACCESSIBILITY_FONT_SCALE_THRESHOLD

    Column(
        modifier =
            modifier
                .fillMaxWidth()
                .background(Tokens.Canvas.surface.color)
                .testTag("encryptionGate.banner")
    ) {
        if (stacked) {
            Column(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Space.inset, vertical = Tokens.Space.small),
                verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
            ) {
                NoticeCopyRow(icon = icon, title = title, detail = detail, modifier = Modifier.fillMaxWidth())
                NoticeActionButton(label = actionLabel, onClick = onAction)
            }
        } else {
            Row(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Space.inset, vertical = Tokens.Space.small),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Space.medium),
                verticalAlignment = Alignment.CenterVertically
            ) {
                NoticeCopyRow(icon = icon, title = title, detail = detail, modifier = Modifier.weight(1f))
                NoticeActionButton(label = actionLabel, onClick = onAction)
            }
        }
        HorizontalDivider(thickness = Tokens.Size.hairline, color = Tokens.Line.border.color)
    }
}

@Composable
private fun NoticeCopyRow(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    title: String,
    detail: String,
    modifier: Modifier = Modifier
) {
    Row(
        modifier = modifier.semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.Top
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = Tokens.Text.tint.color
        )
        Column(verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)) {
            Text(
                text = title,
                style = Tokens.Typography.label.style,
                color = Tokens.Text.primary.color
            )
            Text(
                text = detail,
                style = Tokens.Typography.caption.style,
                color = Tokens.Text.secondary.color
            )
        }
    }
}

@Composable
private fun NoticeActionButton(label: String, onClick: () -> Unit) {
    OutlinedButton(
        onClick = onClick,
        modifier =
            Modifier
                .heightIn(min = Tokens.Size.minimumHitArea)
                .testTag("encryptionGate.banner.action"),
        shape = RoundedCornerShape(Tokens.Radius.control),
        border = BorderStroke(Tokens.Size.hairline, Tokens.Line.border.color),
        contentPadding = PaddingValues(horizontal = Tokens.Space.medium, vertical = Tokens.Space.small),
        colors =
            ButtonDefaults.outlinedButtonColors(
                containerColor = Tokens.Canvas.background.color,
                contentColor = Tokens.Text.primary.color
            )
    ) {
        Text(text = label, style = Tokens.Typography.label.style)
    }
}
