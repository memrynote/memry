package com.memrynote.app.features.unlock

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import com.memrynote.app.R
import com.memrynote.app.app.SecureWindow
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.MemryTextField
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.measuredColumn
import com.memrynote.app.features.unlock.CloudResetStore.Step
import java.text.DateFormat
import java.time.Instant
import java.util.Date
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.delay

@Composable
internal fun CloudResetScreen(store: CloudResetStore, onLink: (() -> Unit)?) {
    SecureWindow()
    BackHandler { store.close() }
    Column(
        modifier = Modifier.safeDrawingPadding().imePadding().verticalScroll(rememberScrollState())
            .measuredColumn(Tokens.Size.form)
            .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.screenBlock),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.section)
    ) {
        when (store.step) {
            Step.CHECKING -> Action(R.string.cloud_reset_check, !store.busy, onClick = store::checkStatus)

            Step.OPTIONS -> {
                Heading(R.string.cloud_reset_options_title, R.string.cloud_reset_options_detail)
                if (onLink != null) {
                    Action(R.string.cloud_reset_link, !store.busy) {
                        store.close()
                        onLink()
                    }
                }
                Action(R.string.cloud_reset_review, !store.busy, MemryButtonKind.SECONDARY, store::review)
            }

            Step.REVIEW -> {
                Heading(R.string.cloud_reset_review_title, R.string.cloud_reset_review_detail)
                Text(stringResource(R.string.cloud_reset_keep))
                Action(R.string.cloud_reset_send, !store.busy, onClick = store::send)
            }

            Step.CODE, Step.CONFIRM -> ResetInput(store)

            Step.WAITING -> Countdown(store)

            Step.DELETING -> Progress(store)

            Step.CANCELED -> Heading(R.string.cloud_reset_canceled, R.string.cloud_reset_canceled_detail)

            Step.NEEDS_VAULT -> {
                Text(stringResource(R.string.cloud_reset_complete), style = Tokens.Typography.screenTitle.style)
                Action(R.string.cloud_reset_create_vault, !store.busy, onClick = store::createVault)
            }

            Step.COMPLETED -> {
                Heading(R.string.cloud_reset_complete, R.string.cloud_reset_complete_detail)
                Action(R.string.auth_action_start_over, !store.busy) { store.checkStatus(reconnect = true) }
            }
        }
        store.error?.let { Text(stringResource(it)) }
        TextButton(onClick = store::close, enabled = !store.busy, modifier = Modifier.fillMaxWidth()) {
            Text(stringResource(R.string.cloud_reset_back))
        }
    }
}

private const val CODE_LENGTH = 6

@Composable
private fun ResetInput(store: CloudResetStore) {
    val confirming = store.step == Step.CONFIRM
    if (confirming) {
        Heading(R.string.cloud_reset_confirm_title, R.string.cloud_reset_confirm_detail)
    } else {
        Heading(R.string.cloud_reset_code_title, R.string.cloud_reset_code_detail)
    }
    MemryTextField(
        value = store.input,
        onValueChange = { store.input = if (confirming) it else it.filter(Char::isDigit).take(CODE_LENGTH) },
        enabled = !store.busy,
        label = stringResource(if (confirming) R.string.cloud_reset_confirm_label else R.string.cloud_reset_code_label)
    )
    if (confirming) {
        Action(
            R.string.cloud_reset_schedule,
            !store.busy && store.input == "RESET",
            MemryButtonKind.DESTRUCTIVE,
            store::schedule
        )
    } else {
        Action(R.string.cloud_reset_next, !store.busy && store.input.length == CODE_LENGTH, onClick = store::confirm)
    }
    Action(R.string.cloud_reset_resend, !store.busy, MemryButtonKind.SECONDARY, store::send)
}

@Composable
private fun Countdown(store: CloudResetStore) {
    var remaining by remember(store.deadline) { mutableLongStateOf(store.deadline - Instant.now().epochSecond) }
    LaunchedEffect(store.deadline) {
        while (remaining > 0) {
            delay(1.seconds)
            remaining = store.deadline - Instant.now().epochSecond
        }
    }
    val deadline = DateFormat.getDateTimeInstance().format(Date.from(Instant.ofEpochSecond(store.deadline)))
    Text(stringResource(R.string.cloud_reset_scheduled), style = Tokens.Typography.screenTitle.style)
    Text(stringResource(R.string.cloud_reset_deadline, deadline))
    Text(
        remaining.coerceAtLeast(0).seconds.toComponents { hours, minutes, seconds, _ ->
            listOf(hours, minutes, seconds).joinToString(":") { it.toString().padStart(2, '0') }
        }
    )
    Action(R.string.cloud_reset_cancel, !store.busy, onClick = store::cancel)
    if (remaining <= 0) StatusActions(store)
}

@Composable
private fun Progress(store: CloudResetStore) {
    Heading(R.string.cloud_reset_progress, R.string.cloud_reset_progress_detail)
    StatusActions(store)
}

@Composable
private fun StatusActions(store: CloudResetStore) {
    Action(R.string.cloud_reset_check, !store.busy, onClick = store::checkStatus)
    if (store.error != null) {
        Action(R.string.auth_action_start_over, !store.busy) { store.checkStatus(reconnect = true) }
    }
}

@Composable
private fun Heading(title: Int, detail: Int) {
    Text(stringResource(title), style = Tokens.Typography.screenTitle.style)
    Text(stringResource(detail), color = Tokens.Text.secondary.color)
}

@Composable
private fun Action(label: Int, enabled: Boolean, kind: MemryButtonKind = MemryButtonKind.PRIMARY, onClick: () -> Unit) {
    MemryButton(kind = kind, enabled = enabled, onClick = onClick) {
        Text(stringResource(label))
    }
}
