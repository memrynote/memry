@file:Suppress("MatchingDeclarationName")

package com.memrynote.app.features.vaults

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import com.memrynote.app.R
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.measuredColumn
import com.memrynote.app.features.unlock.EncryptionGateState
import com.memrynote.core.BillingStatus

object LocalVaultCopy {
    @Composable
    fun detail(localName: String, targetName: String, deviceNoun: String, billing: BillingStatus?): String {
        if (billing == null) {
            return stringResource(
                R.string.vaults_local_prompt_detail_no_billing,
                localName,
                deviceNoun
            )
        }
        val plan = EncryptionGateState.displayPlanName(billing.plan)
        val count = pluralStringResource(R.plurals.vaults_count, billing.maxVaults.toInt(), billing.maxVaults.toInt())
        return if (plan != null) {
            stringResource(
                R.string.vaults_local_prompt_detail_named_plan,
                localName,
                deviceNoun,
                plan,
                count,
                targetName
            )
        } else {
            stringResource(
                R.string.vaults_local_prompt_detail_unnamed_plan,
                localName,
                deviceNoun,
                count,
                targetName
            )
        }
    }

    @Composable
    fun cardDetail(billing: BillingStatus, deviceNoun: String): String {
        val plan = EncryptionGateState.displayPlanName(billing.plan) ?: billing.plan
        val count = pluralStringResource(R.plurals.vaults_count, billing.maxVaults.toInt(), billing.maxVaults.toInt())
        return stringResource(R.string.vaults_local_card_detail, deviceNoun, plan, count)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList")
@Composable
fun LocalVaultPromptSheet(
    prompt: LocalVaultPrompt,
    billing: BillingStatus?,
    isMerging: Boolean,
    deviceNoun: String,
    onMerge: () -> Unit,
    onKeep: () -> Unit,
    onSeePlans: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier
) {
    val localName = VaultLabel.of(prompt.local).localizedText()
    val targetName = VaultLabel.of(prompt.target).localizedText()
    val sheetState =
        rememberModalBottomSheetState(
            skipPartiallyExpanded = true,
            confirmValueChange = { !isMerging }
        )

    ModalBottomSheet(
        onDismissRequest = { if (!isMerging) onDismiss() },
        modifier = modifier.testTag("localVault.prompt"),
        sheetState = sheetState,
        containerColor = Tokens.Canvas.background.color,
        contentColor = Tokens.Text.primary.color,
        properties = ModalBottomSheetProperties(shouldDismissOnBackPress = !isMerging),
        contentWindowInsets = { WindowInsets.ime.union(WindowInsets.navigationBars) }
    ) {
        PromptSheetHeader(isMerging = isMerging, onDismiss = onDismiss)
        PromptSheetBody(
            localName = localName,
            targetName = targetName,
            deviceNoun = deviceNoun,
            billing = billing,
            failure = prompt.failure,
            isMerging = isMerging,
            onMerge = onMerge,
            onKeep = onKeep,
            onSeePlans = {
                onDismiss()
                onSeePlans()
            }
        )
    }
}

@Composable
private fun PromptSheetHeader(isMerging: Boolean, onDismiss: () -> Unit) {
    Row(modifier = Modifier.fillMaxWidth().padding(horizontal = Tokens.Space.inset)) {
        Spacer(modifier = Modifier.weight(1f))
        TextButton(
            onClick = onDismiss,
            enabled = !isMerging,
            modifier =
                Modifier
                    .heightIn(min = Tokens.Size.minimumHitArea)
                    .testTag("localVault.notNow")
        ) {
            Text(
                text = stringResource(R.string.vaults_local_prompt_not_now),
                style = Tokens.Typography.supporting.style,
                color = if (isMerging) Tokens.Text.tertiary.color else Tokens.Text.primary.color
            )
        }
    }
}

@Suppress("LongParameterList")
@Composable
private fun PromptSheetBody(
    localName: String,
    targetName: String,
    deviceNoun: String,
    billing: BillingStatus?,
    failure: com.memrynote.app.core.UserFacingError?,
    isMerging: Boolean,
    onMerge: () -> Unit,
    onKeep: () -> Unit,
    onSeePlans: () -> Unit
) {
    Column(
        modifier =
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .measuredColumn(Tokens.Size.form)
                .padding(horizontal = Tokens.Space.screenInline)
                .padding(top = Tokens.Space.small, bottom = Tokens.Space.screenBlock),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.section)
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
        ) {
            Text(
                text = stringResource(R.string.vaults_local_prompt_title, localName),
                style = Tokens.Typography.screenTitle.style,
                color = Tokens.Text.primary.color,
                modifier = Modifier.semantics { heading() }
            )
            Text(
                text = LocalVaultCopy.detail(localName, targetName, deviceNoun, billing),
                style = Tokens.Typography.body.style,
                color = Tokens.Text.secondary.color
            )
        }

        if (failure != null) {
            ErrorNotice(error = failure, code = null, modifier = Modifier.testTag("localVault.errorNotice"))
        }

        PromptChoice(
            title = stringResource(R.string.vaults_local_prompt_merge, targetName),
            detail = stringResource(R.string.vaults_local_prompt_merge_detail, targetName),
            kind = MemryButtonKind.PRIMARY,
            enabled = !isMerging,
            tag = "localVault.merge",
            onClick = onMerge
        )

        PromptChoice(
            title = stringResource(R.string.vaults_local_prompt_keep, deviceNoun),
            detail = stringResource(R.string.vaults_local_prompt_keep_detail),
            kind = MemryButtonKind.SECONDARY,
            enabled = !isMerging,
            tag = "localVault.keep",
            onClick = onKeep
        )

        MemryButton(
            kind = MemryButtonKind.SECONDARY,
            onClick = onSeePlans,
            enabled = !isMerging,
            modifier = Modifier.testTag("localVault.plans")
        ) {
            Text(text = stringResource(R.string.vaults_local_prompt_plans))
        }
    }
}

@Suppress("LongParameterList")
@Composable
private fun PromptChoice(
    title: String,
    detail: String,
    kind: MemryButtonKind,
    enabled: Boolean,
    tag: String,
    onClick: () -> Unit
) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
    ) {
        MemryButton(
            kind = kind,
            onClick = onClick,
            enabled = enabled,
            modifier = Modifier.testTag(tag)
        ) {
            Text(text = title)
        }
        Text(
            text = detail,
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color
        )
    }
}
