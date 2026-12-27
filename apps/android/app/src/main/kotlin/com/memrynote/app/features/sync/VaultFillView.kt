package com.memrynote.app.features.sync

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.testTag
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.calmSpec
import com.memrynote.core.SyncPhase
import com.memrynote.core.SyncProgress
import java.text.NumberFormat
import kotlin.math.roundToInt

@Composable
fun VaultFillContainer(
    fill: VaultFillStore?,
    registryOutage: Boolean,
    modifier: Modifier = Modifier,
    topStatusBarPadding: Boolean = false,
    content: @Composable () -> Unit
) {
    if (fill == null) {
        content()
        return
    }
    LaunchedEffect(fill, registryOutage) {
        fill.setRegistryOutage(registryOutage)
    }
    LaunchedEffect(fill) {
        fill.begin()
    }
    val strip by fill.strip.collectAsStateWithLifecycle()
    val isQuiet by fill.isQuiet.collectAsStateWithLifecycle()
    val banner by fill.banner.collectAsStateWithLifecycle()

    VaultFillLayout(
        strip = strip,
        isQuiet = isQuiet,
        banner = banner,
        onRetry = fill::retry,
        topStatusBarPadding = topStatusBarPadding,
        modifier = modifier,
        content = content
    )
}

@Suppress("LongParameterList")
@Composable
fun VaultFillLayout(
    strip: SyncProgress?,
    isQuiet: Boolean,
    banner: FillBanner,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
    topStatusBarPadding: Boolean = false,
    content: @Composable () -> Unit
) {
    var displayedStrip by remember { mutableStateOf(strip) }
    if (strip != null) {
        displayedStrip = strip
    }
    val stripTransition = remember { MutableTransitionState(strip != null) }
    stripTransition.targetState = strip != null
    val hasHeader = stripTransition.currentState || stripTransition.targetState || banner is FillBanner.Failure

    Column(
        modifier =
            modifier
                .fillMaxSize()
                .background(Tokens.Canvas.background.color)
                .testTag("sync.fillContainer")
    ) {
        VaultFillHeader(
            stripTransition = stripTransition,
            displayedStrip = displayedStrip,
            isQuiet = isQuiet,
            banner = banner,
            onRetry = onRetry,
            topStatusBarPadding = topStatusBarPadding && hasHeader
        )
        Box(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .then(
                        if (topStatusBarPadding && hasHeader) {
                            Modifier.consumeWindowInsets(WindowInsets.statusBars)
                        } else {
                            Modifier
                        }
                    )
        ) {
            content()
        }
    }
}

@Suppress("LongParameterList")
@Composable
private fun VaultFillHeader(
    stripTransition: MutableTransitionState<Boolean>,
    displayedStrip: SyncProgress?,
    isQuiet: Boolean,
    banner: FillBanner,
    onRetry: () -> Unit,
    topStatusBarPadding: Boolean
) {
    val fadeSpec = calmSpec<Float>(Tokens.Motion.NORMAL)
    Column(
        modifier =
            Modifier
                .fillMaxWidth()
                .then(if (topStatusBarPadding) Modifier.windowInsetsPadding(WindowInsets.statusBars) else Modifier)
    ) {
        AnimatedVisibility(
            visibleState = stripTransition,
            enter = fadeIn(fadeSpec),
            exit = fadeOut(fadeSpec)
        ) {
            displayedStrip?.let { progress ->
                FirstSyncStrip(progress = progress, quiet = isQuiet)
            }
        }
        if (banner is FillBanner.Failure) {
            SyncFailureNotice(
                error = banner.error,
                onRetry = onRetry,
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.inset)
            )
        }
    }
}

@Composable
fun FirstSyncStrip(progress: SyncProgress, quiet: Boolean, modifier: Modifier = Modifier) {
    val locale = LocalLocale.current.platformLocale
    val formatter = remember(locale) { NumberFormat.getIntegerInstance(locale) }
    val doneText = formatter.format(progress.completed.toLong())
    val totalValue = progress.total
    val totalText = totalValue?.let { formatter.format(it.toLong()) }
    val countLabel = stripCountText(progress.phase, doneText, totalText)
    val quietLabel = stripStillWorkingText(doneText, totalText)

    val hasDeterminateTotal = totalValue != null && totalValue > 0UL
    val fraction =
        if (hasDeterminateTotal) {
            (progress.completed.coerceAtMost(totalValue).toFloat() / totalValue.toFloat()).coerceIn(0f, 1f)
        } else {
            0f
        }
    val percentDescription =
        if (hasDeterminateTotal) {
            stringResource(R.string.sync_progress_percent, (fraction * PERCENT_SCALE).roundToInt())
        } else {
            null
        }
    val animatedFraction by animateFloatAsState(
        targetValue = fraction,
        animationSpec = calmSpec(Tokens.Motion.NORMAL),
        label = "first-sync-progress"
    )

    Column(
        modifier =
            modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small)
                .testTag("sync.firstSyncStrip")
                .semantics(mergeDescendants = true) {
                    contentDescription = if (quiet) quietLabel else countLabel
                    if (percentDescription != null) {
                        stateDescription = percentDescription
                    }
                },
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
    ) {
        FirstSyncStripLabels(countLabel = countLabel, quietLabel = quietLabel, quiet = quiet)
        if (hasDeterminateTotal) {
            LinearProgressIndicator(
                progress = { animatedFraction },
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .clearAndSetSemantics { testTag = "sync.firstSyncStrip.bar" },
                color = Tokens.Tint.base.color,
                trackColor = Tokens.Canvas.surfaceActive.color
            )
        }
    }
}

@Composable
private fun FirstSyncStripLabels(countLabel: String, quietLabel: String, quiet: Boolean) {
    val textStyle = Tokens.Typography.supporting.style.copy(fontFeatureSettings = "tnum")
    // Both labels are laid out together so swapping to "Still working" never changes the strip height.
    Box(
        modifier = Modifier.fillMaxWidth(),
        contentAlignment = Alignment.TopStart
    ) {
        Text(
            text = countLabel,
            style = textStyle,
            color = Tokens.Text.secondary.color,
            modifier =
                Modifier
                    .fillMaxWidth()
                    .alpha(if (quiet) 0f else 1f)
                    .semantics { if (quiet) hideFromAccessibility() }
                    .testTag("sync.firstSyncStrip.count")
        )
        Text(
            text = quietLabel,
            style = textStyle,
            color = Tokens.Text.secondary.color,
            modifier =
                Modifier
                    .fillMaxWidth()
                    .alpha(if (quiet) 1f else 0f)
                    .semantics { if (!quiet) hideFromAccessibility() }
                    .testTag("sync.firstSyncStrip.stillWorking")
        )
    }
}

@Composable
fun SyncFailureNotice(error: UserFacingError, onRetry: () -> Unit, modifier: Modifier = Modifier) {
    Column(
        modifier = modifier.fillMaxWidth().testTag("sync.failureNotice"),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        ErrorNotice(error = error, code = null)
        Text(
            text = stringResource(R.string.sync_failure_arrived_below),
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color,
            modifier = Modifier.fillMaxWidth()
        )
        if (error.recourse == UserFacingError.Recourse.RETRY) {
            MemryButton(
                kind = MemryButtonKind.SECONDARY,
                onClick = onRetry,
                modifier = Modifier.testTag("sync.failureNotice.continue")
            ) {
                Text(text = stringResource(R.string.sync_failure_continue))
            }
        }
    }
}

@Composable
private fun stripCountText(phase: SyncPhase, done: String, total: String?): String = when (phase) {
    SyncPhase.BODIES ->
        if (total != null) {
            stringResource(R.string.sync_strip_bodies_of, done, total)
        } else {
            stringResource(R.string.sync_strip_bodies_count, done)
        }

    SyncPhase.RECORDS,
    SyncPhase.DONE ->
        if (total != null) {
            stringResource(R.string.sync_strip_notes_of, done, total)
        } else {
            stringResource(R.string.sync_strip_notes_count, done)
        }
}

@Composable
private fun stripStillWorkingText(done: String, total: String?): String = if (total != null) {
    stringResource(R.string.sync_strip_still_working_of, done, total)
} else {
    stringResource(R.string.sync_strip_still_working_count, done)
}

private const val PERCENT_SCALE = 100f
