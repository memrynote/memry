package com.memrynote.app.features.vaults

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import com.memrynote.app.R
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.Tokens

@Composable
internal fun SessionExpiredBanner(onReconnect: () -> Unit) {
    Column(
        modifier =
            Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.inset)
                .testTag("vaults.sessionExpired"),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Text(
            text = stringResource(R.string.vaults_session_expired),
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color
        )
        MemryButton(
            kind = MemryButtonKind.SECONDARY,
            onClick = onReconnect,
            modifier = Modifier.testTag("vaults.signInAgain")
        ) {
            Text(text = stringResource(R.string.vaults_sign_in_again))
        }
    }
}

@Composable
internal fun RegistryNoticeBanner(error: UserFacingError, isRechecking: Boolean, onRecheck: () -> Unit) {
    Column(
        modifier =
            Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.inset)
                .testTag("vaults.registryNotice"),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        ErrorNotice(error = error, code = null)
        MemryButton(
            kind = MemryButtonKind.SECONDARY,
            onClick = onRecheck,
            enabled = !isRechecking,
            modifier = Modifier.testTag("vaults.registryNotice.retry")
        ) {
            Text(
                text =
                    if (isRechecking) {
                        stringResource(R.string.vaults_checking)
                    } else {
                        stringResource(R.string.vaults_try_again)
                    }
            )
        }
    }
}

@Composable
internal fun RemovedVaultBanner(deviceNoun: String, onDismiss: () -> Unit, modifier: Modifier = Modifier) {
    Column(
        modifier = modifier.fillMaxWidth().testTag("vaults.removedNotice"),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Text(
            text = stringResource(R.string.vaults_removed_detail, deviceNoun),
            style = Tokens.Typography.body.style,
            color = Tokens.Text.secondary.color
        )
        MemryButton(
            kind = MemryButtonKind.SECONDARY,
            onClick = onDismiss,
            modifier = Modifier.testTag("vaults.removedNotice.dismiss")
        ) {
            Text(text = stringResource(R.string.vaults_removed_dismiss))
        }
    }
}
