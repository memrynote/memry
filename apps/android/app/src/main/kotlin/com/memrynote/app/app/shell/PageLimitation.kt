package com.memrynote.app.app.shell

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.NoticeScreen
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.measuredColumn

@Composable
fun PageLimitation(tab: VaultTab, modifier: Modifier = Modifier) {
    val title = stringResource(tab.pageTitleRes)
    val detail = stringResource(R.string.shell_page_limitation_detail, title)
    val pageTag = "shell.page.${tab.id}"
    if (tab == VaultTab.NOTES) {
        NotesPageLimitation(title = title, detail = detail, modifier = modifier.testTag(pageTag))
    } else {
        NoticeScreen(
            icon = MemryIcons.hourglass,
            title = title,
            detail = detail,
            modifier = modifier.testTag(pageTag),
            actions = {}
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun NotesPageLimitation(title: String, detail: String, modifier: Modifier) {
    Column(
        modifier =
            modifier
                .fillMaxSize()
                .background(Tokens.Canvas.background.color)
    ) {
        TopAppBar(
            title = {
                Text(
                    text = title,
                    style = Tokens.Typography.screenTitle.style,
                    color = Tokens.Text.primary.color,
                    modifier = Modifier.semantics { heading() }
                )
            },
            navigationIcon = { SwitchVaultToolbarButton() },
            actions = { QuickCaptureToolbarButton() },
            colors =
                TopAppBarDefaults.topAppBarColors(
                    containerColor = Tokens.Canvas.background.color,
                    titleContentColor = Tokens.Text.primary.color,
                    navigationIconContentColor = Tokens.Text.primary.color,
                    actionIconContentColor = Tokens.Text.primary.color
                )
        )
        NotesLimitationBody(detail = detail, modifier = Modifier.fillMaxWidth().weight(1f))
    }
}

@Composable
private fun NotesLimitationBody(detail: String, modifier: Modifier) {
    Box(modifier = modifier.verticalScroll(rememberScrollState())) {
        Column(
            modifier =
                Modifier
                    .measuredColumn(Tokens.Size.form)
                    .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.screenBlock),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.section)
        ) {
            Spacer(modifier = Modifier.height(Tokens.Space.small))
            Box(
                modifier =
                    Modifier
                        .size(Tokens.Size.actionHeight)
                        .background(
                            color = Tokens.Canvas.surface.color,
                            shape = RoundedCornerShape(Tokens.Radius.card)
                        ),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = MemryIcons.hourglass,
                    contentDescription = null,
                    tint = Tokens.Text.primary.color
                )
            }
            Text(
                text = detail,
                style = Tokens.Typography.body.style,
                color = Tokens.Text.secondary.color
            )
        }
    }
}
