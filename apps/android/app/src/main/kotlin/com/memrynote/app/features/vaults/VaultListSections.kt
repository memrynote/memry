package com.memrynote.app.features.vaults

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemryMark
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.blockSurface
import com.memrynote.app.design.calmSpec
import com.memrynote.app.design.measuredColumn
import com.memrynote.core.VaultSummary

private const val VAULT_ROW_TILE_DP = 40
private const val VAULT_ROW_MARK_DP = 20

@Composable
internal fun VaultSelectionContent(
    state: VaultListUiState,
    actions: VaultListActions,
    deviceNoun: String,
    modifier: Modifier
) {
    val calmFloat = calmSpec<Float>(Tokens.Motion.NORMAL)
    Box(
        modifier =
            modifier
                .fillMaxSize()
                .background(Tokens.Canvas.background.color)
                .windowInsetsPadding(WindowInsets.safeDrawing)
                .testTag("vaults.selection")
    ) {
        AnimatedContent(
            targetState = state.phase,
            transitionSpec = { fadeIn(calmFloat) togetherWith fadeOut(calmFloat) },
            label = "vault-selection-phase"
        ) { phase ->
            when (phase) {
                VaultSelectionPhase.Loading ->
                    WorkingNotice(
                        message = stringResource(R.string.vaults_loading),
                        tag = "vaults.loading"
                    )

                is VaultSelectionPhase.Opening ->
                    WorkingNotice(
                        message = stringResource(R.string.vaults_opening, VaultLabel.of(phase.vault).localizedText()),
                        tag = "vaults.opening"
                    )

                is VaultSelectionPhase.Choosing,
                VaultSelectionPhase.Empty,
                VaultSelectionPhase.Offline,
                is VaultSelectionPhase.Unreadable,
                is VaultSelectionPhase.Opened,
                is VaultSelectionPhase.FailedToOpen ->
                    VaultSelectionScrollColumn(
                        phase = phase,
                        state = state,
                        actions = actions,
                        deviceNoun = deviceNoun
                    )
            }
        }
    }
}

@Composable
private fun VaultSelectionScrollColumn(
    phase: VaultSelectionPhase,
    state: VaultListUiState,
    actions: VaultListActions,
    deviceNoun: String
) {
    Column(
        modifier =
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .measuredColumn(Tokens.Size.form)
                .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.screenBlock),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.section)
    ) {
        if (state.removedVault != null) {
            RemovedVaultBanner(deviceNoun = deviceNoun, onDismiss = actions.onDismissRemovedVault)
        }
        VaultSelectionPhaseBody(phase = phase, state = state, actions = actions, deviceNoun = deviceNoun)
    }
}

@Composable
private fun VaultSelectionPhaseBody(
    phase: VaultSelectionPhase,
    state: VaultListUiState,
    actions: VaultListActions,
    deviceNoun: String
) {
    when (phase) {
        is VaultSelectionPhase.Choosing -> {
            VaultPhaseHeader(
                title = stringResource(R.string.vaults_choose_title),
                detail = stringResource(R.string.vaults_choose_detail, deviceNoun)
            )
            VaultChoiceList(summaries = phase.vaults, deviceNoun = deviceNoun, onChoose = actions.onSelect)
        }

        VaultSelectionPhase.Empty -> {
            VaultPhaseHeader(title = stringResource(R.string.vaults_empty_title), detail = null)
            RetryButton(stringResource(R.string.vaults_try_again), actions.onChooseAgain, "vaults.empty.retry")
        }

        VaultSelectionPhase.Offline -> {
            VaultPhaseHeader(
                title = stringResource(R.string.vaults_offline_title),
                detail = stringResource(R.string.vaults_offline_detail, deviceNoun)
            )
            RetryButton(stringResource(R.string.vaults_try_again), actions.onChooseAgain, "vaults.offline.retry")
        }

        is VaultSelectionPhase.Unreadable -> {
            VaultPhaseHeader(title = stringResource(R.string.vaults_unreadable_title), detail = null)
            ErrorNotice(error = phase.error, code = null, modifier = Modifier.testTag("vaults.unreadable.error"))
            RetryButton(stringResource(R.string.vaults_try_again), actions.onChooseAgain, "vaults.unreadable.retry")
        }

        is VaultSelectionPhase.Opened -> {
            OpenedVaultNoticeBody(
                label = VaultLabel.of(phase.vault),
                deviceNoun = deviceNoun,
                isSwitchable = state.isSwitchable,
                canAskAboutLocalVault = state.canAskAboutLocalVault,
                onSwitchVault = actions.onChooseAgain,
                onAskAboutLocalVault = actions.onAskAboutLocalVault
            )
        }

        is VaultSelectionPhase.FailedToOpen -> {
            FailedToOpenSection(phase = phase, isSwitchable = state.isSwitchable, onRetry = actions.onChooseAgain)
        }

        VaultSelectionPhase.Loading,
        is VaultSelectionPhase.Opening -> Unit
    }
}

@Composable
private fun FailedToOpenSection(phase: VaultSelectionPhase.FailedToOpen, isSwitchable: Boolean, onRetry: () -> Unit) {
    val label = VaultLabel.of(phase.vault).localizedText()
    VaultPhaseHeader(title = stringResource(R.string.vaults_failed_title, label), detail = null)
    ErrorNotice(error = phase.error, code = null, modifier = Modifier.testTag("vaults.failed.error"))
    val retryLabel =
        if (isSwitchable) {
            stringResource(R.string.vaults_choose_another)
        } else {
            stringResource(R.string.vaults_try_again)
        }
    RetryButton(retryLabel, onRetry, "vaults.failed.retry")
}

@Composable
private fun WorkingNotice(message: String, tag: String) {
    Column(
        modifier = Modifier.fillMaxSize().padding(horizontal = Tokens.Space.screenInline).testTag(tag),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.inset, Alignment.CenterVertically)
    ) {
        CircularProgressIndicator(
            color = Tokens.Text.secondary.color,
            trackColor = Tokens.Line.border.color
        )
        Text(
            text = message,
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color,
            textAlign = TextAlign.Center
        )
    }
}

@Composable
private fun VaultPhaseHeader(title: String, detail: String?) {
    Column(
        modifier = Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Text(
            text = title,
            style = Tokens.Typography.screenTitle.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.semantics { heading() }
        )
        if (detail != null) {
            Text(
                text = detail,
                style = Tokens.Typography.body.style,
                color = Tokens.Text.secondary.color
            )
        }
    }
}

@Composable
private fun VaultChoiceList(summaries: List<VaultSummary>, deviceNoun: String, onChoose: (VaultSummary) -> Unit) {
    val clickLabel = stringResource(R.string.vaults_open_click_label, deviceNoun)
    Column(
        modifier = Modifier.fillMaxWidth().testTag("vaults.choiceList"),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
    ) {
        for (summary in summaries) {
            val label = VaultLabel.of(summary)
            val title = label.localizedText()
            Surface(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = Tokens.Size.minimumHitArea)
                        .clip(RoundedCornerShape(Tokens.Radius.control))
                        .blockSurface(radius = Tokens.Radius.control)
                        .clickable(onClickLabel = clickLabel) { onChoose(summary) }
                        .testTag("vaults.choice.${summary.id}"),
                color = Tokens.Canvas.surface.color,
                shape = RoundedCornerShape(Tokens.Radius.control)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(Tokens.Space.inset),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Space.medium),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Box(
                        modifier =
                            Modifier
                                .size(VAULT_ROW_TILE_DP.dp)
                                .background(
                                    color = Tokens.Canvas.surfaceActive.color,
                                    shape = RoundedCornerShape(Tokens.Radius.control)
                                ),
                        contentAlignment = Alignment.Center
                    ) {
                        MemryMark(
                            modifier = Modifier.height(VAULT_ROW_MARK_DP.dp),
                            tint = Tokens.Text.secondary.color
                        )
                    }
                    Text(
                        text = title,
                        style = Tokens.Typography.heading.style,
                        color = if (label.isPlaceholder) Tokens.Text.secondary.color else Tokens.Text.primary.color,
                        modifier = Modifier.weight(1f)
                    )
                    Icon(
                        imageVector = MemryIcons.chevronForward,
                        contentDescription = null,
                        tint = Tokens.Text.secondary.color
                    )
                }
            }
        }
    }
}

@Composable
private fun RetryButton(label: String, onClick: () -> Unit, tag: String) {
    MemryButton(
        kind = MemryButtonKind.SECONDARY,
        onClick = onClick,
        modifier = Modifier.testTag(tag)
    ) {
        Text(text = label)
    }
}
