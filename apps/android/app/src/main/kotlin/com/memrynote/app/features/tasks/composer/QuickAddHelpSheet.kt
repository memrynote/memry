package com.memrynote.app.features.tasks.composer

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import com.memrynote.app.R
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.Tokens

private const val SYNTAX_COL_WEIGHT = 0.42f
private const val MEANING_COL_WEIGHT = 0.58f

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongMethod")
@Composable
fun QuickAddHelpSheet(onDismiss: () -> Unit) {
    val shortcuts =
        listOf(
            "@today" to R.string.tasks_quick_add_help_today,
            "@tomorrow 3pm" to R.string.tasks_quick_add_help_tomorrow,
            "@next mon" to R.string.tasks_quick_add_help_next_monday,
            "@jan 15" to R.string.tasks_quick_add_help_date,
            "every mon" to R.string.tasks_quick_add_help_every_monday,
            "every 2 weeks" to R.string.tasks_quick_add_help_every_two_weeks,
            "!high" to R.string.tasks_quick_add_help_priority,
            "+project" to R.string.tasks_quick_add_help_project,
            "#tag" to R.string.tasks_quick_add_help_tag,
            "[[note]]" to R.string.tasks_quick_add_help_note
        )

    MemrySheet(
        onDismissRequest = onDismiss,
        title = stringResource(R.string.tasks_quick_add_help_title),
        skipPartiallyExpanded = true
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small)
                    .testTag("tasks.quickAdd.helpSheet"),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
        ) {
            for ((syntax, meaningRes) in shortcuts) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(vertical = Tokens.Space.tight),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Space.medium),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = syntax,
                        style = Tokens.Typography.technicalCaption.style,
                        color = Tokens.Text.tint.color,
                        modifier = Modifier.weight(SYNTAX_COL_WEIGHT)
                    )
                    Text(
                        text = stringResource(meaningRes),
                        style = Tokens.Typography.supporting.style,
                        color = Tokens.Text.primary.color,
                        modifier = Modifier.weight(MEANING_COL_WEIGHT)
                    )
                }
            }
            HorizontalDivider(color = Tokens.Line.border.color)
            Text(
                text = stringResource(R.string.tasks_quick_add_help_example),
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.secondary.color
            )
            Text(
                text = stringResource(R.string.tasks_quick_add_help_accept),
                style = Tokens.Typography.caption.style,
                color = Tokens.Text.tertiary.color
            )
        }
    }
}
