package com.memrynote.app.features.unlock

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.NoticeScreen
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.measuredColumn
import kotlinx.coroutines.launch

private val PROGRESS_INDICATOR_SIZE = 20.dp
private val PROGRESS_STROKE_WIDTH = 2.dp

@Suppress("LongParameterList")
@Composable
fun AccountSetupRoute(
    store: AccountSetupStore,
    deviceNoun: String,
    onEstablished: () -> Unit,
    onAlreadyConfigured: () -> Unit,
    modifier: Modifier = Modifier,
    onDismiss: (() -> Unit)? = null
) {
    val phase by store.phase.collectAsStateWithLifecycle()
    val confirmationIndices by store.confirmationIndices.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()

    LaunchedEffect(store) {
        store.begin()
    }
    LaunchedEffect(phase) {
        when (phase) {
            SetupPhase.Established -> onEstablished()

            SetupPhase.AlreadyConfigured -> onAlreadyConfigured()

            SetupPhase.Checking,
            SetupPhase.Intro,
            is SetupPhase.Phrase,
            is SetupPhase.Confirming,
            SetupPhase.Establishing,
            is SetupPhase.Failed -> Unit
        }
    }

    AccountSetupScreen(
        phase = phase,
        planName = store.planName,
        confirmationIndices = confirmationIndices,
        answers = store.answers,
        canFinishConfirmation = store.canFinishConfirmation,
        canDismiss = store.canDismiss,
        deviceNoun = deviceNoun,
        isWordCorrect = store::isCorrect,
        onCreateKey = { scope.launch { store.createRecoveryKey() } },
        onWrittenDown = store::continueToConfirmation,
        onShowPhraseAgain = store::showPhraseAgain,
        onAnswerChange = store::updateAnswer,
        onFinishSetup = { scope.launch { store.establish() } },
        onRetry = { scope.launch { store.startOver() } },
        onDismiss = onDismiss,
        modifier = modifier
    )
}

@Suppress("LongParameterList")
@Composable
fun AccountSetupScreen(
    phase: SetupPhase,
    planName: String?,
    confirmationIndices: List<Int>,
    answers: Map<Int, String>,
    canFinishConfirmation: Boolean,
    canDismiss: Boolean,
    deviceNoun: String,
    isWordCorrect: (String, Int) -> Boolean,
    onCreateKey: () -> Unit,
    onWrittenDown: () -> Unit,
    onShowPhraseAgain: () -> Unit,
    onAnswerChange: (Int, String) -> Unit,
    onFinishSetup: () -> Unit,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
    onDismiss: (() -> Unit)? = null
) {
    Scaffold(
        modifier = modifier.fillMaxSize().testTag("setup.root"),
        containerColor = Tokens.Canvas.background.color,
        contentWindowInsets = WindowInsets.safeDrawing
    ) { innerPadding ->
        Column(
            modifier =
                Modifier
                    .fillMaxSize()
                    .padding(innerPadding)
        ) {
            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                SetupPhaseBody(
                    phase = phase,
                    planName = planName,
                    confirmationIndices = confirmationIndices,
                    answers = answers,
                    canFinishConfirmation = canFinishConfirmation,
                    deviceNoun = deviceNoun,
                    isWordCorrect = isWordCorrect,
                    onCreateKey = onCreateKey,
                    onWrittenDown = onWrittenDown,
                    onShowPhraseAgain = onShowPhraseAgain,
                    onAnswerChange = onAnswerChange,
                    onFinishSetup = onFinishSetup,
                    onRetry = onRetry
                )
            }

            if (canDismiss && onDismiss != null) {
                TextButton(
                    onClick = onDismiss,
                    modifier =
                        Modifier
                            .measuredColumn(Tokens.Size.form)
                            .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small)
                            .heightIn(min = Tokens.Size.minimumHitArea)
                            .testTag("setup.notNow")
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

@Suppress("LongParameterList")
@Composable
private fun SetupPhaseBody(
    phase: SetupPhase,
    planName: String?,
    confirmationIndices: List<Int>,
    answers: Map<Int, String>,
    canFinishConfirmation: Boolean,
    deviceNoun: String,
    isWordCorrect: (String, Int) -> Boolean,
    onCreateKey: () -> Unit,
    onWrittenDown: () -> Unit,
    onShowPhraseAgain: () -> Unit,
    onAnswerChange: (Int, String) -> Unit,
    onFinishSetup: () -> Unit,
    onRetry: () -> Unit
) {
    when (phase) {
        SetupPhase.Checking ->
            CenteredWaitScreen(
                label = stringResource(R.string.unlock_setup_checking),
                tag = "setup.checking"
            )

        SetupPhase.Intro ->
            SetupIntroScreen(
                planName = planName,
                deviceNoun = deviceNoun,
                onCreate = onCreateKey
            )

        is SetupPhase.Phrase ->
            PhraseScreen(
                words = phase.words,
                deviceNoun = deviceNoun,
                onWrittenDown = onWrittenDown
            )

        is SetupPhase.Confirming ->
            ConfirmWordsScreen(
                confirmationIndices = confirmationIndices,
                answers = answers,
                canFinish = canFinishConfirmation,
                isWordCorrect = isWordCorrect,
                onAnswerChange = onAnswerChange,
                onFinish = onFinishSetup,
                onShowPhraseAgain = onShowPhraseAgain
            )

        SetupPhase.Establishing ->
            CenteredWaitScreen(
                label = stringResource(R.string.unlock_setup_establishing),
                tag = "setup.establishing"
            )

        SetupPhase.Established,
        SetupPhase.AlreadyConfigured -> Unit

        is SetupPhase.Failed ->
            SetupFailureScreen(error = phase.error, onRetry = onRetry)
    }
}

@Composable
private fun SetupFailureScreen(error: UserFacingError, onRetry: () -> Unit) {
    NoticeScreen(
        icon = MemryIcons.warning,
        title = error.title,
        detail = error.guidance ?: stringResource(R.string.unlock_setup_failed_fallback_detail),
        modifier = Modifier.testTag("setup.failed")
    ) {
        MemryButton(
            kind = MemryButtonKind.PRIMARY,
            onClick = onRetry,
            modifier = Modifier.testTag("setup.failed.retry")
        ) {
            Text(text = stringResource(R.string.unlock_setup_try_again))
        }
    }
}

@Composable
internal fun CenteredWaitScreen(label: String, tag: String, modifier: Modifier = Modifier) {
    Box(
        modifier =
            modifier
                .fillMaxSize()
                .background(Tokens.Canvas.background.color)
                .testTag(tag),
        contentAlignment = Alignment.Center
    ) {
        ProgressRow(label = label)
    }
}

@Composable
internal fun ProgressRow(label: String, modifier: Modifier = Modifier) {
    Row(
        modifier = modifier.semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.medium),
        verticalAlignment = Alignment.CenterVertically
    ) {
        CircularProgressIndicator(
            modifier = Modifier.size(PROGRESS_INDICATOR_SIZE),
            strokeWidth = PROGRESS_STROKE_WIDTH,
            color = Tokens.Text.secondary.color
        )
        Text(
            text = label,
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color
        )
    }
}
