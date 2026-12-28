package com.memrynote.app.app.shell

import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens

data class ShellToolbarActions(val switchVault: (() -> Unit)? = null, val openQuickCapture: (() -> Unit)? = null)

val LocalShellToolbarActions = staticCompositionLocalOf { ShellToolbarActions() }

@Composable
fun SwitchVaultToolbarButton(modifier: Modifier = Modifier) {
    val switchVault = LocalShellToolbarActions.current.switchVault ?: return
    val label = stringResource(R.string.shell_switch_vault)
    IconButton(
        onClick = switchVault,
        modifier =
            modifier
                .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                .testTag("shell.switchVault")
    ) {
        Icon(
            imageVector = MemryIcons.switchVault,
            contentDescription = label
        )
    }
}

@Composable
fun QuickCaptureToolbarButton(modifier: Modifier = Modifier) {
    val openQuickCapture = LocalShellToolbarActions.current.openQuickCapture ?: return
    val label = stringResource(R.string.shell_quick_capture)
    IconButton(
        onClick = openQuickCapture,
        modifier =
            modifier
                .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                .testTag("capture.open")
    ) {
        Icon(
            imageVector = MemryIcons.quickCapture,
            contentDescription = label
        )
    }
}
