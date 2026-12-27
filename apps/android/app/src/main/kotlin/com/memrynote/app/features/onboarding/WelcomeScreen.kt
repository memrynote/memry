package com.memrynote.app.features.onboarding

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.memrynote.app.R
import com.memrynote.app.core.ThisDevice
import com.memrynote.app.design.BackNavigationIcon
import com.memrynote.app.design.BrandLockup
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.ThisDeviceIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.measuredColumn
import com.memrynote.app.design.rememberReduceMotion
import kotlinx.coroutines.launch

private const val PAGE_COUNT = 2
private const val PAGE_PROMISE = 0
private const val PAGE_TRUST = 1
private const val ACTIVE_DOT_WIDTH_DP = 18
private const val INACTIVE_DOT_WIDTH_DP = 4
private const val DOT_HEIGHT_DP = 4
private const val DOT_SPACING_DP = 6
private const val LOCKUP_MARK_HEIGHT_SP = 14

@Composable
fun WelcomeScreen(
    device: ThisDevice,
    onFinish: () -> Unit,
    onSignIn: () -> Unit,
    onTracked: () -> Unit,
    modifier: Modifier = Modifier
) {
    val pagerState = rememberPagerState(pageCount = { PAGE_COUNT })
    val pagerScope = rememberCoroutineScope()
    val reduceMotion = rememberReduceMotion()
    var tracked by rememberSaveable { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        if (!tracked) {
            tracked = true
            onTracked()
        }
    }

    val scrollToPage: (Int) -> Unit = { target ->
        pagerScope.launch {
            if (reduceMotion) {
                pagerState.scrollToPage(target)
            } else {
                pagerState.animateScrollToPage(target)
            }
        }
    }

    BackHandler(enabled = pagerState.currentPage == PAGE_TRUST) {
        scrollToPage(PAGE_PROMISE)
    }

    Scaffold(
        modifier = modifier.fillMaxSize().testTag("onboarding.welcome"),
        containerColor = Tokens.Canvas.background.color,
        contentWindowInsets = WindowInsets.safeDrawing
    ) { innerPadding ->
        Column(
            modifier = Modifier.fillMaxSize().padding(innerPadding)
        ) {
            WelcomeHeader(
                showBack = pagerState.currentPage == PAGE_TRUST,
                onBack = { scrollToPage(PAGE_PROMISE) }
            )

            HorizontalPager(
                state = pagerState,
                modifier = Modifier.fillMaxWidth().weight(1f)
            ) { page ->
                when (page) {
                    PAGE_PROMISE -> PromisePage(deviceNoun = device.noun)
                    else -> TrustPage(device = device)
                }
            }

            WelcomeFooter(
                currentPage = pagerState.currentPage,
                onPrimary = {
                    if (pagerState.currentPage == PAGE_PROMISE) {
                        scrollToPage(PAGE_TRUST)
                    } else {
                        onFinish()
                    }
                },
                onSignIn = onSignIn
            )
        }
    }
}

@Composable
private fun WelcomeHeader(showBack: Boolean, onBack: () -> Unit) {
    Box(
        modifier =
            Modifier
                .fillMaxWidth()
                .measuredColumn(Tokens.Size.form)
                .padding(horizontal = Tokens.Space.screenInline)
                .padding(top = Tokens.Space.small)
                .heightIn(min = Tokens.Size.minimumHitArea)
    ) {
        if (showBack) {
            BackNavigationIcon(
                onClick = onBack,
                modifier = Modifier.align(Alignment.CenterStart).testTag("onboarding.welcome.back")
            )
        }
        BrandLockup(
            markHeight = LOCKUP_MARK_HEIGHT_SP.sp,
            role = Tokens.Typography.label,
            modifier = Modifier.align(Alignment.Center)
        )
    }
}

@Composable
private fun PromisePage(deviceNoun: String) {
    Column(
        modifier =
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .measuredColumn(Tokens.Size.form)
                .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.section)
                .semantics(mergeDescendants = true) {}
                .testTag("onboarding.welcome.page1"),
        verticalArrangement = Arrangement.Center
    ) {
        Text(
            text = stringResource(R.string.onboarding_welcome_title),
            style = Tokens.Typography.welcomeHeadline.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.semantics { heading() }
        )
        Spacer(modifier = Modifier.height(Tokens.Space.inset))
        Text(
            text = stringResource(R.string.onboarding_welcome_detail, deviceNoun),
            style = Tokens.Typography.body.style,
            color = Tokens.Text.secondary.color
        )
    }
}

@Composable
private fun TrustPage(device: ThisDevice) {
    Column(
        modifier =
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .measuredColumn(Tokens.Size.form)
                .padding(horizontal = Tokens.Space.screenInline)
                .padding(top = Tokens.Space.section, bottom = Tokens.Space.inset)
                .testTag("onboarding.welcome.page2"),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.section)
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
        ) {
            Text(
                text = stringResource(R.string.onboarding_trust_title),
                style = Tokens.Typography.screenTitle.style,
                color = Tokens.Text.primary.color,
                modifier = Modifier.semantics { heading() }
            )
            Text(
                text = stringResource(R.string.onboarding_trust_detail),
                style = Tokens.Typography.body.style,
                color = Tokens.Text.secondary.color
            )
        }

        Column(modifier = Modifier.fillMaxWidth()) {
            FactRow(
                icon = MemryIcons.lock,
                tinted = true,
                title = stringResource(R.string.onboarding_fact_encrypted_title),
                detail = stringResource(R.string.onboarding_fact_encrypted_detail)
            )
            HorizontalDivider(thickness = Tokens.Size.hairline, color = Tokens.Line.border.color)
            FactRow(
                icon = ThisDeviceIcons.device(device),
                tinted = false,
                title = stringResource(R.string.onboarding_fact_offline_title),
                detail = stringResource(R.string.onboarding_fact_offline_detail, device.noun)
            )
            HorizontalDivider(thickness = Tokens.Size.hairline, color = Tokens.Line.border.color)
            FactRow(
                icon = ThisDeviceIcons.withComputer(device),
                tinted = false,
                title = stringResource(R.string.onboarding_fact_sync_title),
                detail = stringResource(R.string.onboarding_fact_sync_detail)
            )
        }
    }
}

@Composable
private fun FactRow(icon: ImageVector, tinted: Boolean, title: String, detail: String) {
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .padding(vertical = Tokens.Space.inset)
                .semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.inset),
        verticalAlignment = Alignment.Top
    ) {
        Box(
            modifier = Modifier.width(Tokens.Space.section),
            contentAlignment = Alignment.TopStart
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = if (tinted) Tokens.Tint.base.color else Tokens.Text.primary.color
            )
        }
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
        ) {
            Text(
                text = title,
                style = Tokens.Typography.heading.style,
                color = Tokens.Text.primary.color
            )
            Text(
                text = detail,
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.secondary.color
            )
        }
    }
}

@Composable
private fun WelcomeFooter(currentPage: Int, onPrimary: () -> Unit, onSignIn: () -> Unit) {
    Column(
        modifier =
            Modifier
                .fillMaxWidth()
                .measuredColumn(Tokens.Size.form)
                .padding(horizontal = Tokens.Space.screenInline)
                .padding(bottom = Tokens.Space.inset),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.inset)
    ) {
        PageDots(currentPage = currentPage)
        MemryButton(
            kind = MemryButtonKind.PRIMARY,
            onClick = onPrimary,
            modifier = Modifier.testTag("onboarding.welcome.primary")
        ) {
            Text(
                text =
                    if (currentPage == PAGE_PROMISE) {
                        stringResource(R.string.onboarding_welcome_get_started)
                    } else {
                        stringResource(R.string.onboarding_welcome_continue)
                    }
            )
        }
        if (currentPage == PAGE_PROMISE) {
            TextButton(
                onClick = onSignIn,
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = Tokens.Size.minimumHitArea)
                        .testTag("onboarding.welcome.signIn")
            ) {
                Text(
                    text = stringResource(R.string.onboarding_welcome_sign_in),
                    style = Tokens.Typography.supporting.style,
                    color = Tokens.Text.primary.color,
                    textAlign = TextAlign.Center
                )
            }
        } else {
            Box(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = Tokens.Size.minimumHitArea),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    text = stringResource(R.string.onboarding_welcome_open_source),
                    style = Tokens.Typography.caption.style,
                    color = Tokens.Text.secondary.color,
                    textAlign = TextAlign.Center
                )
            }
        }
    }
}

@Composable
private fun PageDots(currentPage: Int) {
    Row(
        modifier = Modifier.clearAndSetSemantics {},
        horizontalArrangement = Arrangement.spacedBy(DOT_SPACING_DP.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        repeat(PAGE_COUNT) { index ->
            val selected = index == currentPage
            Box(
                modifier =
                    Modifier
                        .width(if (selected) ACTIVE_DOT_WIDTH_DP.dp else INACTIVE_DOT_WIDTH_DP.dp)
                        .height(DOT_HEIGHT_DP.dp)
                        .background(
                            color = if (selected) Tokens.Tint.base.color else Tokens.Line.border.color,
                            shape = CircleShape
                        )
            )
        }
    }
}
