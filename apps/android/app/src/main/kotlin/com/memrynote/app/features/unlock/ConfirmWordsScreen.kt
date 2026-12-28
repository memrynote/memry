package com.memrynote.app.features.unlock

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.VisualTransformation
import com.memrynote.app.R
import com.memrynote.app.app.SecureWindow
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemryTextField
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.measuredColumn

@Suppress("LongParameterList")
@Composable
fun ConfirmWordsScreen(
    confirmationIndices: List<Int>,
    answers: Map<Int, String>,
    canFinish: Boolean,
    isWordCorrect: (String, Int) -> Boolean,
    onAnswerChange: (Int, String) -> Unit,
    onFinish: () -> Unit,
    onShowPhraseAgain: () -> Unit,
    modifier: Modifier = Modifier
) {
    SecureWindow()
    BackHandler(onBack = onShowPhraseAgain)
    val firstFocus = remember { FocusRequester() }
    val focusManager = LocalFocusManager.current

    LaunchedEffect(confirmationIndices) {
        if (confirmationIndices.isNotEmpty()) {
            firstFocus.requestFocus()
        }
    }

    Box(
        modifier =
            modifier
                .fillMaxSize()
                .background(Tokens.Canvas.background.color)
                .imePadding()
                .verticalScroll(rememberScrollState())
                .testTag("setup.confirm")
    ) {
        Column(
            modifier =
                Modifier
                    .measuredColumn(Tokens.Size.form)
                    .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.inset),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.section)
        ) {
            ConfirmWordsHeader()
            ConfirmWordsFields(
                confirmationIndices = confirmationIndices,
                answers = answers,
                canFinish = canFinish,
                firstFocus = firstFocus,
                isWordCorrect = isWordCorrect,
                onAnswerChange = onAnswerChange,
                onFinish = {
                    focusManager.clearFocus()
                    onFinish()
                }
            )
            ConfirmWordsActions(
                canFinish = canFinish,
                onFinish = {
                    focusManager.clearFocus()
                    onFinish()
                },
                onShowPhraseAgain = onShowPhraseAgain
            )
        }
    }
}

@Composable
private fun ConfirmWordsHeader() {
    Column(
        modifier = Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Text(
            text = stringResource(R.string.unlock_setup_confirm_title),
            style = Tokens.Typography.sectionTitle.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.semantics { heading() }
        )
        Text(
            text = stringResource(R.string.unlock_setup_confirm_detail),
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color
        )
    }
}

@Suppress("LongParameterList")
@Composable
private fun ConfirmWordsFields(
    confirmationIndices: List<Int>,
    answers: Map<Int, String>,
    canFinish: Boolean,
    firstFocus: FocusRequester,
    isWordCorrect: (String, Int) -> Boolean,
    onAnswerChange: (Int, String) -> Unit,
    onFinish: () -> Unit
) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.inset)
    ) {
        confirmationIndices.forEachIndexed { position, wordIndex ->
            val text = answers[wordIndex].orEmpty()
            val isLast = position == confirmationIndices.lastIndex
            WordCheckField(
                number = wordIndex + 1,
                text = text,
                isCorrect = isWordCorrect(text, wordIndex),
                imeAction = if (isLast) ImeAction.Done else ImeAction.Next,
                onValueChange = { onAnswerChange(wordIndex, it) },
                onDone = { if (canFinish) onFinish() },
                modifier =
                    Modifier
                        .then(if (position == 0) Modifier.focusRequester(firstFocus) else Modifier)
                        .testTag("setup.confirm.field.${wordIndex + 1}")
            )
        }
    }
}

@Composable
private fun ConfirmWordsActions(canFinish: Boolean, onFinish: () -> Unit, onShowPhraseAgain: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        MemryButton(
            kind = MemryButtonKind.PRIMARY,
            onClick = onFinish,
            enabled = canFinish,
            modifier = Modifier.testTag("setup.confirm.finish")
        ) {
            Text(text = stringResource(R.string.unlock_setup_finish))
        }

        TextButton(
            onClick = onShowPhraseAgain,
            modifier =
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = Tokens.Size.minimumHitArea)
                    .testTag("setup.confirm.showAgain")
        ) {
            Text(
                text = stringResource(R.string.unlock_setup_show_again),
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.primary.color
            )
        }
    }
}

@Suppress("LongParameterList")
@Composable
private fun WordCheckField(
    number: Int,
    text: String,
    isCorrect: Boolean,
    imeAction: ImeAction,
    onValueChange: (String) -> Unit,
    onDone: () -> Unit,
    modifier: Modifier = Modifier
) {
    val statusText =
        if (isCorrect) {
            stringResource(R.string.unlock_setup_word_correct)
        } else {
            stringResource(R.string.unlock_setup_word_not_yet)
        }
    MemryTextField(
        value = text,
        onValueChange = onValueChange,
        label = stringResource(R.string.unlock_setup_word_label, number),
        modifier = modifier.semantics { stateDescription = statusText },
        singleLine = true,
        textStyle = Tokens.Typography.recoveryMaterial.style,
        trailingIcon =
            if (isCorrect) {
                {
                    Icon(
                        imageVector = MemryIcons.check,
                        contentDescription = null,
                        tint = Tokens.Interaction.actionFill.color
                    )
                }
            } else {
                null
            },
        visualTransformation = VisualTransformation.None,
        keyboardOptions =
            KeyboardOptions(
                keyboardType = KeyboardType.Password,
                autoCorrectEnabled = false,
                capitalization = KeyboardCapitalization.None,
                imeAction = imeAction
            ),
        keyboardActions = KeyboardActions(onDone = { onDone() })
    )
}
