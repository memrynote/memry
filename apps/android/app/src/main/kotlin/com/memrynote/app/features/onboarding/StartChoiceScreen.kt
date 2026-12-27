package com.memrynote.app.features.onboarding

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.RadioButton
import androidx.compose.material3.RadioButtonDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.memrynote.app.R
import com.memrynote.app.core.ThisDevice
import com.memrynote.app.design.BrandLockup
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.ThisDeviceIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.measuredColumn

private enum class StartChoice {
    LOCAL,
    SYNC
}

private const val LOCKUP_MARK_HEIGHT_SP = 14
private const val SELECTED_BORDER_DP = 2
private const val BADGE_FILL_ALPHA = 0.12f
private const val BADGE_VERTICAL_PADDING_DP = 2

@Composable
fun StartChoiceScreen(device: ThisDevice, onLocal: () -> Unit, onSync: () -> Unit, modifier: Modifier = Modifier) {
    var choice by rememberSaveable { mutableStateOf(StartChoice.LOCAL) }

    Scaffold(
        modifier = modifier.fillMaxSize().testTag("onboarding.choice"),
        containerColor = Tokens.Canvas.background.color,
        contentWindowInsets = WindowInsets.safeDrawing
    ) { innerPadding ->
        Column(modifier = Modifier.fillMaxSize().padding(innerPadding)) {
            StartChoiceHeader()
            StartChoiceBody(
                device = device,
                choice = choice,
                onSelect = { choice = it },
                modifier = Modifier.fillMaxWidth().weight(1f)
            )
            StartChoiceFooter(
                choice = choice,
                onContinue = {
                    when (choice) {
                        StartChoice.LOCAL -> onLocal()
                        StartChoice.SYNC -> onSync()
                    }
                }
            )
        }
    }
}

@Composable
private fun StartChoiceHeader() {
    Box(
        modifier =
            Modifier
                .fillMaxWidth()
                .padding(top = Tokens.Space.small)
                .heightIn(min = Tokens.Size.minimumHitArea),
        contentAlignment = Alignment.Center
    ) {
        BrandLockup(
            markHeight = LOCKUP_MARK_HEIGHT_SP.sp,
            role = Tokens.Typography.label
        )
    }
}

@Composable
private fun StartChoiceBody(
    device: ThisDevice,
    choice: StartChoice,
    onSelect: (StartChoice) -> Unit,
    modifier: Modifier = Modifier
) {
    Column(
        modifier =
            modifier
                .verticalScroll(rememberScrollState())
                .measuredColumn(Tokens.Size.form)
                .padding(horizontal = Tokens.Space.screenInline)
                .padding(top = Tokens.Space.screenBlock, bottom = Tokens.Space.inset),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.section)
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
        ) {
            Text(
                text = stringResource(R.string.onboarding_choice_title),
                style = Tokens.Typography.welcomeHeadline.style,
                color = Tokens.Text.primary.color,
                modifier = Modifier.semantics { heading() }
            )
            Text(
                text = stringResource(R.string.onboarding_choice_detail, device.noun),
                style = Tokens.Typography.body.style,
                color = Tokens.Text.secondary.color
            )
        }

        Column(
            modifier = Modifier.fillMaxWidth().selectableGroup(),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
        ) {
            StartChoiceCard(
                icon = ThisDeviceIcons.device(device),
                title = stringResource(R.string.onboarding_choice_local_title, device.noun),
                badge = stringResource(R.string.onboarding_choice_free_badge),
                detail = stringResource(R.string.onboarding_choice_local_detail),
                selected = choice == StartChoice.LOCAL,
                onSelect = { onSelect(StartChoice.LOCAL) },
                modifier = Modifier.testTag("onboarding.choice.local")
            )
            StartChoiceCard(
                icon = ThisDeviceIcons.withComputer(device),
                title = stringResource(R.string.onboarding_choice_sync_title),
                badge = null,
                detail = stringResource(R.string.onboarding_choice_sync_detail),
                selected = choice == StartChoice.SYNC,
                onSelect = { onSelect(StartChoice.SYNC) },
                modifier = Modifier.testTag("onboarding.choice.sync")
            )
        }
    }
}

@Composable
private fun StartChoiceFooter(choice: StartChoice, onContinue: () -> Unit) {
    Column(
        modifier =
            Modifier
                .fillMaxWidth()
                .measuredColumn(Tokens.Size.form)
                .padding(horizontal = Tokens.Space.screenInline)
                .padding(bottom = Tokens.Space.inset),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.inset),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        MemryButton(
            kind = MemryButtonKind.PRIMARY,
            onClick = onContinue,
            modifier = Modifier.testTag("onboarding.choice.continue")
        ) {
            Text(
                text =
                    when (choice) {
                        StartChoice.LOCAL -> stringResource(R.string.onboarding_choice_start_writing)
                        StartChoice.SYNC -> stringResource(R.string.onboarding_choice_continue)
                    }
            )
        }
        Text(
            text = stringResource(R.string.onboarding_choice_footnote),
            style = Tokens.Typography.caption.style,
            color = Tokens.Text.secondary.color,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth()
        )
    }
}

@Suppress("LongParameterList")
@Composable
private fun StartChoiceCard(
    icon: ImageVector,
    title: String,
    badge: String?,
    detail: String,
    selected: Boolean,
    onSelect: () -> Unit,
    modifier: Modifier = Modifier
) {
    val labelWithBadge =
        if (badge != null) {
            stringResource(R.string.onboarding_choice_card_with_badge, title, badge)
        } else {
            title
        }
    Surface(
        modifier =
            modifier
                .fillMaxWidth()
                .selectable(selected = selected, role = Role.RadioButton, onClick = onSelect)
                .semantics(mergeDescendants = true) { contentDescription = "$labelWithBadge. $detail" },
        shape = RoundedCornerShape(Tokens.Radius.panel),
        color = Tokens.Canvas.background.color,
        border =
            BorderStroke(
                width = if (selected) SELECTED_BORDER_DP.dp else Tokens.Size.hairline,
                color = if (selected) Tokens.Tint.base.color else Tokens.Line.border.color
            )
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(Tokens.Space.inset),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.inset),
            verticalAlignment = Alignment.Top
        ) {
            StartChoiceIconTile(icon = icon, selected = selected)
            StartChoiceCardText(title = title, badge = badge, detail = detail, modifier = Modifier.weight(1f))
            RadioButton(
                selected = selected,
                onClick = null,
                colors =
                    RadioButtonDefaults.colors(
                        selectedColor = Tokens.Tint.base.color,
                        unselectedColor = Tokens.Line.border.color
                    )
            )
        }
    }
}

@Composable
private fun StartChoiceIconTile(icon: ImageVector, selected: Boolean) {
    Box(
        modifier =
            Modifier
                .size(Tokens.Size.minimumHitArea)
                .background(
                    color = Tokens.Canvas.surface.color,
                    shape = RoundedCornerShape(Tokens.Radius.card)
                ),
        contentAlignment = Alignment.Center
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = if (selected) Tokens.Tint.base.color else Tokens.Text.primary.color
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun StartChoiceCardText(title: String, badge: String?, detail: String, modifier: Modifier = Modifier) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)) {
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
            itemVerticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = title,
                style = Tokens.Typography.heading.style,
                color = Tokens.Text.primary.color
            )
            if (badge != null) {
                Text(
                    text = badge,
                    style = Tokens.Typography.caption.style.copy(fontWeight = FontWeight.SemiBold),
                    color = Tokens.Text.tint.color,
                    maxLines = 1,
                    softWrap = false,
                    modifier =
                        Modifier
                            .background(
                                color = Tokens.Tint.base.color.copy(alpha = BADGE_FILL_ALPHA),
                                shape = CircleShape
                            )
                            .padding(
                                horizontal = Tokens.Space.small,
                                vertical = BADGE_VERTICAL_PADDING_DP.dp
                            )
                )
            }
        }
        Text(
            text = detail,
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color
        )
    }
}
