package com.memrynote.app.features.unlock

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.VisualTransformation
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.app.SecureWindow
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.MemryTextField
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.measuredColumn

private const val PHRASE_MIN_LINES = 4
private const val PHRASE_MAX_LINES = 8

@Composable
fun RecoveryPhraseRoute(
    store: RecoveryPhraseStore,
    modifier: Modifier = Modifier,
    onBack: (() -> Unit)? = null,
    onDismiss: (() -> Unit)? = null
) {
    val isWorking by store.isWorking.collectAsStateWithLifecycle()
    val error by store.error.collectAsStateWithLifecycle()
    val highlightedWord by store.highlightedWord.collectAsStateWithLifecycle()

    val reset = store.reset
    if (!isWorking && reset != null && reset.visible) {
        CloudResetScreen(reset, onBack)
        return
    }

    RecoveryPhraseScreen(
        onForgot = reset?.let { it::open },
        phrase = store.phrase,
        typedWords = store.typedWords,
        typedWordCount = store.typedWordCount,
        isWorking = isWorking,
        canSubmit = store.canSubmit,
        error = error,
        visibleCode = store.visibleErrorCode(),
        highlightedWord = highlightedWord,
        onPhraseChange = { store.phrase = it },
        onSubmit = { store.submitUnlock() },
        onBack = onBack,
        onDismiss = onDismiss,
        modifier = modifier
    )
}

@Suppress("LongParameterList")
@Composable
fun RecoveryPhraseScreen(
    phrase: String,
    typedWords: List<String>,
    typedWordCount: Int,
    isWorking: Boolean,
    canSubmit: Boolean,
    error: UserFacingError?,
    visibleCode: String?,
    highlightedWord: Int?,
    onPhraseChange: (String) -> Unit,
    onSubmit: () -> Unit,
    modifier: Modifier = Modifier,
    onForgot: (() -> Unit)? = null,
    onBack: (() -> Unit)? = null,
    onDismiss: (() -> Unit)? = null
) {
    SecureWindow()
    val focusRequester = remember { FocusRequester() }
    val focusManager = LocalFocusManager.current

    LaunchedEffect(Unit) {
        focusRequester.requestFocus()
    }

    Scaffold(
        modifier = modifier.fillMaxSize().testTag("unlock.phrase"),
        containerColor = Tokens.Canvas.background.color,
        contentWindowInsets = WindowInsets.safeDrawing
    ) { innerPadding ->
        val submit: () -> Unit = {
            focusManager.clearFocus()
            onSubmit()
        }
        RecoveryPhraseBody(
            innerPadding = innerPadding,
            phrase = phrase,
            typedWords = typedWords,
            typedWordCount = typedWordCount,
            isWorking = isWorking,
            canSubmit = canSubmit,
            error = error,
            visibleCode = visibleCode,
            highlightedWord = highlightedWord,
            focusRequester = focusRequester,
            onPhraseChange = onPhraseChange,
            onSubmit = submit,
            onForgot = onForgot,
            onBack = onBack,
            onDismiss = onDismiss
        )
    }
}

@Suppress("LongParameterList")
@Composable
private fun RecoveryPhraseBody(
    innerPadding: PaddingValues,
    phrase: String,
    typedWords: List<String>,
    typedWordCount: Int,
    isWorking: Boolean,
    canSubmit: Boolean,
    error: UserFacingError?,
    visibleCode: String?,
    highlightedWord: Int?,
    focusRequester: FocusRequester,
    onPhraseChange: (String) -> Unit,
    onSubmit: () -> Unit,
    onForgot: (() -> Unit)?,
    onBack: (() -> Unit)?,
    onDismiss: (() -> Unit)?
) {
    Box(
        modifier =
            Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .imePadding()
                .verticalScroll(rememberScrollState())
    ) {
        Column(
            modifier =
                Modifier
                    .measuredColumn(Tokens.Size.form)
                    .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.screenBlock),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.section)
        ) {
            PhraseHeader()
            PhraseInputSection(
                phrase = phrase,
                typedWordCount = typedWordCount,
                enabled = !isWorking,
                canSubmit = canSubmit,
                focusRequester = focusRequester,
                onPhraseChange = onPhraseChange,
                onSubmit = onSubmit
            )
            if (highlightedWord != null) {
                WordReview(words = typedWords, highlighted = highlightedWord)
            }
            if (error != null) {
                ErrorNotice(
                    error = error,
                    code = visibleCode,
                    modifier = Modifier.testTag("unlock.phrase.error")
                )
            }
            PhraseActions(
                isWorking = isWorking,
                canSubmit = canSubmit,
                onSubmit = onSubmit,
                onBack = onBack,
                onDismiss = onDismiss
            )
            if (!isWorking && onForgot != null) {
                TextButton(onClick = onForgot, modifier = Modifier.fillMaxWidth()) {
                    Text(stringResource(R.string.cloud_reset_forgot))
                }
            }
        }
    }
}

@Composable
private fun PhraseHeader() {
    Column(
        modifier = Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Text(
            text = stringResource(R.string.unlock_phrase_title),
            style = Tokens.Typography.screenTitle.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.semantics { heading() }
        )
        Text(
            text = stringResource(R.string.unlock_phrase_detail),
            style = Tokens.Typography.body.style,
            color = Tokens.Text.secondary.color
        )
    }
}

@Suppress("LongParameterList")
@Composable
private fun PhraseInputSection(
    phrase: String,
    typedWordCount: Int,
    enabled: Boolean,
    canSubmit: Boolean,
    focusRequester: FocusRequester,
    onPhraseChange: (String) -> Unit,
    onSubmit: () -> Unit
) {
    val counter =
        stringResource(R.string.unlock_phrase_counter, typedWordCount, RecoveryPhraseStore.EXPECTED_WORD_COUNT)
    val counterA11y =
        stringResource(R.string.unlock_phrase_counter_a11y, typedWordCount, RecoveryPhraseStore.EXPECTED_WORD_COUNT)

    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        PhraseTextField(
            phrase = phrase,
            enabled = enabled,
            canSubmit = canSubmit,
            focusRequester = focusRequester,
            onPhraseChange = onPhraseChange,
            onSubmit = onSubmit
        )
        Text(
            text = counter,
            style = Tokens.Typography.label.style,
            color = Tokens.Text.secondary.color,
            modifier = Modifier.semantics { contentDescription = counterA11y }.testTag("unlock.phrase.counter")
        )
    }
}

@Suppress("LongParameterList")
@Composable
private fun PhraseTextField(
    phrase: String,
    enabled: Boolean,
    canSubmit: Boolean,
    focusRequester: FocusRequester,
    onPhraseChange: (String) -> Unit,
    onSubmit: () -> Unit
) {
    val label = stringResource(R.string.unlock_phrase_field_label)
    val hint = stringResource(R.string.unlock_phrase_field_hint)
    MemryTextField(
        value = phrase,
        onValueChange = onPhraseChange,
        label = label,
        modifier =
            Modifier
                .focusRequester(focusRequester)
                .semantics {
                    contentDescription = label
                    stateDescription = hint
                }
                .testTag("unlock.phrase.field"),
        enabled = enabled,
        singleLine = false,
        minLines = PHRASE_MIN_LINES,
        maxLines = PHRASE_MAX_LINES,
        textStyle = Tokens.Typography.recoveryMaterial.style,
        visualTransformation = VisualTransformation.None,
        keyboardOptions =
            KeyboardOptions(
                keyboardType = KeyboardType.Password,
                autoCorrectEnabled = false,
                capitalization = KeyboardCapitalization.None,
                imeAction = ImeAction.Done
            ),
        keyboardActions = KeyboardActions(onDone = { if (canSubmit) onSubmit() })
    )
}

@Composable
private fun PhraseActions(
    isWorking: Boolean,
    canSubmit: Boolean,
    onSubmit: () -> Unit,
    onBack: (() -> Unit)?,
    onDismiss: (() -> Unit)?
) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
    ) {
        if (isWorking) {
            ProgressRow(
                label = stringResource(R.string.unlock_phrase_working),
                modifier = Modifier.testTag("unlock.phrase.working")
            )
        } else {
            MemryButton(
                kind = MemryButtonKind.PRIMARY,
                onClick = onSubmit,
                enabled = canSubmit,
                modifier = Modifier.testTag("unlock.phrase.submit")
            ) {
                Text(text = stringResource(R.string.unlock_phrase_submit))
            }
            if (onBack != null) {
                MemryButton(
                    kind = MemryButtonKind.SECONDARY,
                    onClick = onBack,
                    modifier = Modifier.testTag("unlock.phrase.backToLink")
                ) {
                    Text(text = stringResource(R.string.unlock_phrase_switch_to_link))
                }
            }
            if (onDismiss != null) {
                TextButton(
                    onClick = onDismiss,
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = Tokens.Size.minimumHitArea)
                            .testTag("unlock.notNow")
                ) {
                    Text(
                        text = stringResource(R.string.unlock_not_now),
                        style = Tokens.Typography.supporting.style,
                        color = Tokens.Text.secondary.color
                    )
                }
            }
        }
    }
}
