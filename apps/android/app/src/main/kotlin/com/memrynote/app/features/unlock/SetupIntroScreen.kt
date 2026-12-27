package com.memrynote.app.features.unlock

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
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import com.memrynote.app.R
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.measuredColumn

@Composable
fun SetupIntroScreen(planName: String?, deviceNoun: String, onCreate: () -> Unit, modifier: Modifier = Modifier) {
    val headline =
        if (!planName.isNullOrEmpty()) {
            stringResource(R.string.unlock_setup_intro_plan_title, planName)
        } else {
            stringResource(R.string.unlock_setup_intro_default_title)
        }
    val summary =
        if (!planName.isNullOrEmpty()) {
            stringResource(R.string.unlock_setup_intro_plan_summary)
        } else {
            stringResource(R.string.unlock_setup_intro_default_summary)
        }

    Box(
        modifier =
            modifier
                .fillMaxSize()
                .background(Tokens.Canvas.background.color)
                .verticalScroll(rememberScrollState())
                .testTag("setup.intro")
    ) {
        Column(
            modifier =
                Modifier
                    .measuredColumn(Tokens.Size.form)
                    .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.screenBlock),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.section)
        ) {
            Spacer(modifier = Modifier.height(Tokens.Space.section))
            SetupIntroBadge()
            SetupIntroCopy(headline = headline, summary = summary, deviceNoun = deviceNoun)
            MemryButton(
                kind = MemryButtonKind.PRIMARY,
                onClick = onCreate,
                modifier = Modifier.testTag("setup.intro.create")
            ) {
                Text(text = stringResource(R.string.unlock_setup_intro_create))
            }
        }
    }
}

@Composable
private fun SetupIntroBadge() {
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
            imageVector = MemryIcons.key,
            contentDescription = null,
            tint = Tokens.Text.primary.color
        )
    }
}

@Composable
private fun SetupIntroCopy(headline: String, summary: String, deviceNoun: String) {
    Column(
        modifier = Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Text(
            text = headline,
            style = Tokens.Typography.screenTitle.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.semantics { heading() }
        )
        Text(
            text = summary,
            style = Tokens.Typography.body.style,
            color = Tokens.Text.secondary.color
        )
        Text(
            text = stringResource(R.string.unlock_setup_intro_detail, deviceNoun),
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color
        )
    }
}
