package com.memrynote.app.features.auth

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.MemryTextField
import com.memrynote.app.design.OrDivider
import com.memrynote.app.design.Provider
import com.memrynote.app.design.ProviderButton
import com.memrynote.app.design.Tokens

private val PROGRESS_INDICATOR_SIZE = 20.dp
private val PROGRESS_INDICATOR_STROKE = 2.dp

@Suppress("LongParameterList")
@Composable
internal fun SignInFieldSection(
    field: SignInField,
    email: String,
    code: String,
    enabled: Boolean,
    isEnabled: (SignInAction) -> Boolean,
    onEmail: (String) -> Unit,
    onCode: (String) -> Unit,
    onAction: (SignInAction) -> Unit
) {
    when (field) {
        SignInField.EMAIL ->
            EmailInputField(
                email = email,
                enabled = enabled,
                canSend = isEnabled(SignInAction.SEND_CODE),
                onEmail = onEmail,
                onSend = { onAction(SignInAction.SEND_CODE) }
            )

        SignInField.CODE ->
            CodeInputField(
                code = code,
                enabled = enabled,
                canVerify = isEnabled(SignInAction.VERIFY),
                onCode = onCode,
                onVerify = { onAction(SignInAction.VERIFY) }
            )

        SignInField.ABSENT -> Unit
    }
}

@Composable
private fun EmailInputField(
    email: String,
    enabled: Boolean,
    canSend: Boolean,
    onEmail: (String) -> Unit,
    onSend: () -> Unit
) {
    MemryTextField(
        value = email,
        onValueChange = onEmail,
        label = stringResource(R.string.auth_field_email_label),
        placeholder = stringResource(R.string.auth_field_email_placeholder),
        enabled = enabled,
        keyboardOptions =
            KeyboardOptions(
                keyboardType = KeyboardType.Email,
                capitalization = KeyboardCapitalization.None,
                autoCorrectEnabled = false,
                imeAction = ImeAction.Send
            ),
        keyboardActions = KeyboardActions(onSend = { if (canSend) onSend() }),
        modifier =
            Modifier
                .testTag("auth.emailField")
                .semantics { contentType = ContentType.EmailAddress }
    )
}

@Composable
private fun CodeInputField(
    code: String,
    enabled: Boolean,
    canVerify: Boolean,
    onCode: (String) -> Unit,
    onVerify: () -> Unit
) {
    val codeFocusRequester = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        codeFocusRequester.requestFocus()
    }
    MemryTextField(
        value = code,
        onValueChange = onCode,
        label = stringResource(R.string.auth_field_code_label),
        placeholder = stringResource(R.string.auth_field_code_placeholder),
        enabled = enabled,
        textStyle = Tokens.Typography.recoveryMaterial.style,
        keyboardOptions =
            KeyboardOptions(
                keyboardType = KeyboardType.Number,
                imeAction = ImeAction.Done
            ),
        keyboardActions = KeyboardActions(onDone = { if (canVerify) onVerify() }),
        modifier =
            Modifier
                .testTag("auth.codeField")
                .focusRequester(codeFocusRequester)
                .semantics { contentType = ContentType.SmsOtpCode }
    )
}

@Composable
internal fun SignInActionsSection(
    step: SignInStep,
    runningAction: SignInAction?,
    deviceNoun: String,
    isEnabled: (SignInAction) -> Boolean,
    onAction: (SignInAction) -> Unit
) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
    ) {
        if (runningAction != null) {
            SignInProgressRow(label = runningAction.progressText(deviceNoun).asString())
        } else {
            SignInActionButtons(step = step, isEnabled = isEnabled, onAction = onAction)
        }
    }
}

@Composable
private fun SignInProgressRow(label: String) {
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .testTag("auth.progress")
                .semantics(mergeDescendants = true) {
                    liveRegion = LiveRegionMode.Polite
                },
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.medium),
        verticalAlignment = Alignment.CenterVertically
    ) {
        CircularProgressIndicator(
            modifier = Modifier.size(PROGRESS_INDICATOR_SIZE),
            strokeWidth = PROGRESS_INDICATOR_STROKE,
            color = Tokens.Text.secondary.color
        )
        Text(
            text = label,
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color
        )
    }
}

@Composable
private fun SignInActionButtons(
    step: SignInStep,
    isEnabled: (SignInAction) -> Boolean,
    onAction: (SignInAction) -> Unit
) {
    val primary = step.primary
    if (primary != null) {
        MemryButton(
            kind = MemryButtonKind.PRIMARY,
            onClick = { onAction(primary) },
            enabled = isEnabled(primary),
            modifier = Modifier.testTag("auth.primaryAction")
        ) {
            Text(text = stringResource(primary.labelRes))
        }
    }
    val secondary = step.secondary ?: return
    if (secondary == SignInAction.SIGN_IN_WITH_GOOGLE) {
        OrDivider()
        ProviderButton(
            provider = Provider.GOOGLE,
            onClick = { onAction(secondary) },
            enabled = isEnabled(secondary),
            modifier = Modifier.testTag("auth.googleAction")
        )
    } else {
        MemryButton(
            kind = MemryButtonKind.SECONDARY,
            onClick = { onAction(secondary) },
            enabled = isEnabled(secondary),
            modifier = Modifier.testTag("auth.secondaryAction")
        ) {
            Text(text = stringResource(secondary.labelRes))
        }
    }
}
