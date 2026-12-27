@file:Suppress("MatchingDeclarationName")

package com.memrynote.app.design

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics

enum class NoticeTone {
    NEUTRAL,
    DESTRUCTIVE
}

@Suppress("LongParameterList")
@Composable
fun NoticeScreen(
    icon: ImageVector,
    title: String,
    detail: String,
    modifier: Modifier = Modifier,
    tone: NoticeTone = NoticeTone.NEUTRAL,
    actions: @Composable ColumnScope.() -> Unit
) {
    Box(
        modifier =
            modifier
                .fillMaxSize()
                .background(Tokens.Canvas.background.color)
                .verticalScroll(rememberScrollState())
                .windowInsetsPadding(WindowInsets.safeDrawing)
    ) {
        Column(
            modifier =
                Modifier
                    .measuredColumn(Tokens.Size.form)
                    .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.screenBlock),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.section)
        ) {
            Spacer(modifier = Modifier.height(Tokens.Space.section))
            NoticeMarkTile(icon = icon, tone = tone)
            Column(
                modifier = Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
                verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
            ) {
                Text(
                    text = title,
                    style = Tokens.Typography.screenTitle.style,
                    color = Tokens.Text.primary.color,
                    modifier = Modifier.semantics { heading() }
                )
                Text(
                    text = detail,
                    style = Tokens.Typography.body.style,
                    color = Tokens.Text.secondary.color
                )
            }
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium),
                content = actions
            )
        }
    }
}

@Composable
private fun NoticeMarkTile(icon: ImageVector, tone: NoticeTone) {
    val iconTint =
        when (tone) {
            NoticeTone.NEUTRAL -> Tokens.Text.primary.color
            NoticeTone.DESTRUCTIVE -> Tokens.Interaction.destructive.color
        }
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
        Icon(imageVector = icon, contentDescription = null, tint = iconTint)
    }
}
