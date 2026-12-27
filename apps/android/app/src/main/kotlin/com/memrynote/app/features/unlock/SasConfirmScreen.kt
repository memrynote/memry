package com.memrynote.app.features.unlock

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.sp
import com.memrynote.app.R
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.blockSurface
import com.memrynote.app.design.measuredColumn

private val VERIFICATION_CODE_TRACKING = 8.sp

@Suppress("LongParameterList")
@Composable
fun SasConfirmScreen(
    phase: LinkPhase,
    sasCode: String?,
    minutesRemaining: Int?,
    error: UserFacingError?,
    visibleCode: String?,
    deviceNoun: String,
    onStop: () -> Unit,
    onStartAgain: () -> Unit,
    modifier: Modifier = Modifier
) {
    BackHandler(enabled = phase == LinkPhase.CONFIRMING, onBack = onStop)

    Scaffold(
        modifier = modifier.fillMaxSize().testTag("unlock.sas"),
        containerColor = Tokens.Canvas.background.color,
        contentWindowInsets = WindowInsets.safeDrawing
    ) { innerPadding ->
        Box(
            modifier =
                Modifier
                    .fillMaxSize()
                    .padding(innerPadding)
                    .verticalScroll(rememberScrollState())
        ) {
            Column(
                modifier =
                    Modifier
                        .measuredColumn(Tokens.Size.form)
                        .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.screenBlock),
                verticalArrangement = Arrangement.spacedBy(Tokens.Space.section)
            ) {
                when (phase) {
                    LinkPhase.EXPIRED -> SasExpiredSection(onStartAgain = onStartAgain)

                    LinkPhase.LINKED -> SasLinkedSection(deviceNoun = deviceNoun)

                    LinkPhase.IDLE,
                    LinkPhase.SCANNING,
                    LinkPhase.SUBMITTING,
                    LinkPhase.CONFIRMING,
                    LinkPhase.FAILED,
                    LinkPhase.ALREADY_LINKED ->
                        SasComparisonSection(
                            sasCode = sasCode,
                            minutesRemaining = minutesRemaining,
                            deviceNoun = deviceNoun,
                            onStop = onStop
                        )
                }

                if (error != null) {
                    ErrorNotice(
                        error = error,
                        code = visibleCode,
                        modifier = Modifier.testTag("unlock.sas.error")
                    )
                }
            }
        }
    }
}

@Composable
private fun SasComparisonSection(sasCode: String?, minutesRemaining: Int?, deviceNoun: String, onStop: () -> Unit) {
    val windowLine =
        if (minutesRemaining == null) {
            stringResource(R.string.unlock_sas_expires_soon)
        } else {
            pluralStringResource(
                R.plurals.unlock_sas_expires_minutes,
                minutesRemaining,
                minutesRemaining
            )
        }

    Column(
        modifier = Modifier.fillMaxWidth().testTag("unlock.sas.comparing"),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.section)
    ) {
        SasComparisonHeader(deviceNoun = deviceNoun)
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .blockSurface(radius = Tokens.Radius.panel)
                    .padding(Tokens.Space.inset),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
        ) {
            if (sasCode != null) {
                VerificationCode(digits = sasCode)
            }
            Text(
                text = windowLine,
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.secondary.color,
                modifier = Modifier.testTag("unlock.sas.window")
            )
            ProgressRow(
                label = stringResource(R.string.unlock_sas_waiting),
                modifier = Modifier.testTag("unlock.sas.waiting")
            )
        }

        MemryButton(
            kind = MemryButtonKind.SECONDARY,
            onClick = onStop,
            modifier = Modifier.testTag("unlock.sas.stop")
        ) {
            Text(text = stringResource(R.string.unlock_sas_stop))
        }
    }
}

@Composable
private fun SasComparisonHeader(deviceNoun: String) {
    Column(
        modifier = Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Text(
            text = stringResource(R.string.unlock_sas_title),
            style = Tokens.Typography.screenTitle.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.semantics { heading() }
        )
        Text(
            text = stringResource(R.string.unlock_sas_detail, deviceNoun),
            style = Tokens.Typography.body.style,
            color = Tokens.Text.secondary.color
        )
    }
}

@Composable
private fun SasExpiredSection(onStartAgain: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxWidth().testTag("unlock.sas.expired"),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
    ) {
        Row(
            modifier = Modifier.semantics(mergeDescendants = true) {},
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = MemryIcons.schedule,
                contentDescription = null,
                tint = Tokens.Text.primary.color
            )
            Text(
                text = stringResource(R.string.unlock_sas_expired_title),
                style = Tokens.Typography.sectionTitle.style,
                color = Tokens.Text.primary.color,
                modifier = Modifier.semantics { heading() }
            )
        }
        Text(
            text = stringResource(R.string.unlock_sas_expired_detail),
            style = Tokens.Typography.body.style,
            color = Tokens.Text.secondary.color
        )
        MemryButton(
            kind = MemryButtonKind.PRIMARY,
            onClick = onStartAgain,
            modifier = Modifier.testTag("unlock.sas.startAgain")
        ) {
            Text(text = stringResource(R.string.unlock_sas_start_again))
        }
    }
}

@Composable
private fun SasLinkedSection(deviceNoun: String) {
    Column(
        modifier =
            Modifier
                .fillMaxWidth()
                .semantics(mergeDescendants = true) {}
                .testTag("unlock.sas.linked"),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = MemryIcons.checkCircle,
                contentDescription = null,
                tint = Tokens.Text.primary.color
            )
            Text(
                text = stringResource(R.string.unlock_sas_linked_title, deviceNoun),
                style = Tokens.Typography.sectionTitle.style,
                color = Tokens.Text.primary.color,
                modifier = Modifier.semantics { heading() }
            )
        }
        Text(
            text = stringResource(R.string.unlock_sas_linked_detail, deviceNoun),
            style = Tokens.Typography.body.style,
            color = Tokens.Text.secondary.color
        )
    }
}

@Composable
fun VerificationCode(digits: String, modifier: Modifier = Modifier) {
    val spoken = stringResource(R.string.unlock_sas_spoken, spokenDigits(digits))
    Text(
        text = digits,
        style =
            Tokens.Typography.screenTitle.style.copy(
                fontFamily = FontFamily.Monospace,
                letterSpacing = VERIFICATION_CODE_TRACKING
            ),
        color = Tokens.Text.primary.color,
        modifier =
            modifier
                .fillMaxWidth()
                .testTag("unlock.sas.code")
                .clearAndSetSemantics { contentDescription = spoken }
    )
}

internal fun spokenDigits(digits: String): String = digits.map(Char::toString).joinToString(separator = ", ")
