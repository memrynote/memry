package com.memrynote.app.design

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import com.memrynote.app.core.UserFacingError

@Composable
fun ErrorNotice(error: UserFacingError, modifier: Modifier = Modifier, code: String? = null) {
    val icon =
        when (error.recourse) {
            UserFacingError.Recourse.RETRY -> MemryIcons.refresh
            UserFacingError.Recourse.RETRY_LATER -> MemryIcons.schedule
            UserFacingError.Recourse.BLOCKED -> MemryIcons.warning
        }
    val titleColor =
        when (error.recourse) {
            UserFacingError.Recourse.BLOCKED -> Tokens.Interaction.destructive.color

            UserFacingError.Recourse.RETRY,
            UserFacingError.Recourse.RETRY_LATER -> Tokens.Text.primary.color
        }

    Column(
        modifier =
            modifier
                .fillMaxWidth()
                .blockSurface()
                .padding(Tokens.Space.inset)
                .semantics(mergeDescendants = true) {
                    contentDescription = error.text
                    liveRegion = LiveRegionMode.Polite
                },
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
            verticalAlignment = Alignment.Top
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = titleColor
            )
            Text(
                text = error.title,
                style = Tokens.Typography.heading.style,
                color = titleColor
            )
        }
        val guidance = error.guidance
        if (guidance != null) {
            Text(
                text = guidance,
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.secondary.color
            )
        }
        if (code != null) {
            Text(
                text = code,
                style = Tokens.Typography.technicalCaption.style,
                color = Tokens.Text.tertiary.color
            )
        }
    }
}
