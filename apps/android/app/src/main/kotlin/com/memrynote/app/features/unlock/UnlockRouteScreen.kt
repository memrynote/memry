@file:Suppress("MatchingDeclarationName")

package com.memrynote.app.features.unlock

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.ChoiceRow
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.calmSpec
import com.memrynote.app.design.measuredColumn

enum class UnlockRoute {
    PHRASE,
    LINK
}

@Composable
fun UnlockRouteScreen(
    phrase: RecoveryPhraseStore,
    link: DeviceLinkingStore?,
    modifier: Modifier = Modifier,
    onDismiss: (() -> Unit)? = null
) {
    // Only the route choice (not any secret) is saved across configuration changes.
    var route by rememberSaveable { mutableStateOf<UnlockRoute?>(null) }
    val resolvedRoute = if (link == null) UnlockRoute.PHRASE else route

    val recovering by phrase.isWorking.collectAsStateWithLifecycle()
    BackHandler(enabled = recovering || (route != null && link != null)) {
        if (phrase.isWorking.value || link?.phase?.value == LinkPhase.FINALIZING) return@BackHandler
        if (route == UnlockRoute.LINK) link?.requestStop()
        route = null
    }

    val calmFloat = calmSpec<Float>(Tokens.Motion.NORMAL)
    AnimatedContent(
        targetState = resolvedRoute,
        transitionSpec = { fadeIn(calmFloat) togetherWith fadeOut(calmFloat) },
        label = "unlock-route",
        modifier = modifier.fillMaxSize()
    ) { current ->
        when (current) {
            null ->
                UnlockChooserScreen(
                    reset = phrase.reset,
                    onScanDevice = { route = UnlockRoute.LINK },
                    onEnterPhrase = { route = UnlockRoute.PHRASE },
                    onDismiss = onDismiss
                )

            UnlockRoute.PHRASE ->
                RecoveryPhraseRoute(
                    store = phrase,
                    onBack = if (link != null) ({ route = null }) else null,
                    onDismiss = if (link == null) onDismiss else null
                )

            UnlockRoute.LINK ->
                if (link != null) {
                    QrLinkRoute(
                        store = link,
                        onUsePhrase = { route = UnlockRoute.PHRASE }
                    )
                }
        }
    }
}

@Composable
fun UnlockChooserScreen(
    reset: CloudResetStore?,
    onScanDevice: () -> Unit,
    onEnterPhrase: () -> Unit,
    modifier: Modifier = Modifier,
    onDismiss: (() -> Unit)? = null
) {
    if (reset != null && reset.visible) {
        CloudResetScreen(reset, onLink = null)
        return
    }
    Scaffold(
        modifier = modifier.fillMaxSize().testTag("unlock.chooser"),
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
                UnlockChooserHeader()
                UnlockChooserChoices(onScanDevice = onScanDevice, onEnterPhrase = onEnterPhrase)
                Text(
                    text = stringResource(R.string.unlock_route_footnote),
                    style = Tokens.Typography.caption.style,
                    color = Tokens.Text.secondary.color
                )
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
}

@Composable
private fun UnlockChooserHeader() {
    Column(
        modifier = Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Text(
            text = stringResource(R.string.unlock_route_title),
            style = Tokens.Typography.screenTitle.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.semantics { heading() }
        )
        Text(
            text = stringResource(R.string.unlock_route_detail),
            style = Tokens.Typography.body.style,
            color = Tokens.Text.secondary.color
        )
    }
}

@Composable
private fun UnlockChooserChoices(onScanDevice: () -> Unit, onEnterPhrase: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
    ) {
        ChoiceRow(
            icon = MemryIcons.qrCode,
            title = stringResource(R.string.unlock_route_scan_title),
            detail = stringResource(R.string.unlock_route_scan_detail),
            onClick = onScanDevice,
            tinted = true,
            modifier = Modifier.testTag("unlock.chooser.scan")
        )
        ChoiceRow(
            icon = MemryIcons.key,
            title = stringResource(R.string.unlock_route_phrase_title),
            detail = stringResource(R.string.unlock_route_phrase_detail),
            onClick = onEnterPhrase,
            modifier = Modifier.testTag("unlock.chooser.phrase")
        )
    }
}
