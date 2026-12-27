package com.memrynote.app.features.vaults

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import com.memrynote.app.R
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.measuredColumn

@Suppress("LongParameterList")
@Composable
fun OpenedVaultNotice(
    label: VaultLabel,
    deviceNoun: String,
    isSwitchable: Boolean,
    canAskAboutLocalVault: Boolean,
    onSwitchVault: () -> Unit,
    onAskAboutLocalVault: () -> Unit,
    modifier: Modifier = Modifier
) {
    Column(
        modifier =
            modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .measuredColumn(Tokens.Size.form)
                .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.screenBlock),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.section)
    ) {
        OpenedVaultNoticeBody(
            label = label,
            deviceNoun = deviceNoun,
            isSwitchable = isSwitchable,
            canAskAboutLocalVault = canAskAboutLocalVault,
            onSwitchVault = onSwitchVault,
            onAskAboutLocalVault = onAskAboutLocalVault
        )
    }
}

@Suppress("LongParameterList")
@Composable
internal fun OpenedVaultNoticeBody(
    label: VaultLabel,
    deviceNoun: String,
    isSwitchable: Boolean,
    canAskAboutLocalVault: Boolean,
    onSwitchVault: () -> Unit,
    onAskAboutLocalVault: () -> Unit
) {
    Column(
        modifier = Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Text(
            text = label.localizedText(),
            style = Tokens.Typography.screenTitle.style,
            color = if (label.isPlaceholder) Tokens.Text.secondary.color else Tokens.Text.primary.color,
            modifier = Modifier.semantics { heading() }
        )
        Text(
            text = stringResource(R.string.vaults_opened_detail, deviceNoun),
            style = Tokens.Typography.body.style,
            color = Tokens.Text.secondary.color
        )
    }
    if (isSwitchable) {
        MemryButton(
            kind = MemryButtonKind.SECONDARY,
            onClick = onSwitchVault,
            modifier = Modifier.testTag("vaults.switchVault")
        ) {
            Text(text = stringResource(R.string.vaults_switch))
        }
    }
    if (canAskAboutLocalVault) {
        MemryButton(
            kind = MemryButtonKind.SECONDARY,
            onClick = onAskAboutLocalVault,
            modifier = Modifier.testTag("vaults.askAboutLocalVault")
        ) {
            Text(text = stringResource(R.string.vaults_local_choose_action))
        }
    }
}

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
