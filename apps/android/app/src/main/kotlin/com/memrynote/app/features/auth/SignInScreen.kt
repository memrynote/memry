package com.memrynote.app.features.auth

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.BackNavigationIcon
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.calmSpec
import com.memrynote.app.design.measuredColumn

@Suppress("LongParameterList")
@Composable
fun SignInScreen(
    step: SignInStep,
    email: String,
    code: String,
    runningAction: SignInAction?,
    error: UserFacingError?,
    visibleCode: String?,
    isReconnecting: Boolean,
    deviceNoun: String,
    isEnabled: (SignInAction) -> Boolean,
    onEmail: (String) -> Unit,
    onCode: (String) -> Unit,
    onAction: (SignInAction) -> Unit,
    modifier: Modifier = Modifier,
    onBack: (() -> Unit)? = null
) {
    val effectiveBack: (() -> Unit)? =
        onBack ?: if (isReconnecting) ({ onAction(SignInAction.CANCEL_RECONNECT) }) else null
    val backEnabled = effectiveBack != null && runningAction == null

    BackHandler(enabled = effectiveBack != null) {
        if (backEnabled) effectiveBack()
    }

    Scaffold(
        modifier = modifier.fillMaxSize().testTag("auth.signIn"),
        containerColor = Tokens.Canvas.background.color,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            if (effectiveBack != null) {
                SignInTopBar(onBack = effectiveBack, enabled = backEnabled)
            }
        }
    ) { innerPadding ->
        SignInBody(
            innerPadding = innerPadding,
            step = step,
            email = email,
            code = code,
            runningAction = runningAction,
            error = error,
            visibleCode = visibleCode,
            deviceNoun = deviceNoun,
            isEnabled = isEnabled,
            onEmail = onEmail,
            onCode = onCode,
            onAction = onAction
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SignInTopBar(onBack: () -> Unit, enabled: Boolean) {
    TopAppBar(
        title = {},
        navigationIcon = {
            BackNavigationIcon(
                onClick = onBack,
                enabled = enabled,
                modifier = Modifier.testTag("auth.back")
            )
        },
        colors = TopAppBarDefaults.topAppBarColors(containerColor = Tokens.Canvas.background.color)
    )
}

@Suppress("LongParameterList")
@Composable
private fun SignInBody(
    innerPadding: PaddingValues,
    step: SignInStep,
    email: String,
    code: String,
    runningAction: SignInAction?,
    error: UserFacingError?,
    visibleCode: String?,
    deviceNoun: String,
    isEnabled: (SignInAction) -> Boolean,
    onEmail: (String) -> Unit,
    onCode: (String) -> Unit,
    onAction: (SignInAction) -> Unit
) {
    val calmFloat = calmSpec<Float>(Tokens.Motion.NORMAL)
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
            AnimatedContent(
                targetState = step,
                transitionSpec = { fadeIn(calmFloat) togetherWith fadeOut(calmFloat) },
                label = "auth-step-header"
            ) { currentStep ->
                SignInHeader(step = currentStep)
            }

            SignInFieldSection(
                field = step.field,
                email = email,
                code = code,
                enabled = runningAction == null,
                isEnabled = isEnabled,
                onEmail = onEmail,
                onCode = onCode,
                onAction = onAction
            )

            AnimatedContent(
                targetState = error,
                transitionSpec = { fadeIn(calmFloat) togetherWith fadeOut(calmFloat) },
                label = "auth-error"
            ) { currentError ->
                if (currentError != null) {
                    ErrorNotice(
                        error = currentError,
                        code = visibleCode,
                        modifier = Modifier.testTag("auth.errorNotice")
                    )
                }
            }

            SignInActionsSection(
                step = step,
                runningAction = runningAction,
                deviceNoun = deviceNoun,
                isEnabled = isEnabled,
                onAction = onAction
            )
        }
    }
}

@Composable
private fun SignInHeader(step: SignInStep) {
    Column(
        modifier = Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Text(
            text = step.title.asString(),
            style = Tokens.Typography.screenTitle.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.semantics { heading() }
        )
        Text(
            text = step.detail.asString(),
            style = Tokens.Typography.body.style,
            color = Tokens.Text.secondary.color
        )
    }
}
