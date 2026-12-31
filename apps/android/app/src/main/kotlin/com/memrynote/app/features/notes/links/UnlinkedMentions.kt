package com.memrynote.app.features.notes.links

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import com.memrynote.app.R
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.notes.page.JournalLink

@Composable
fun UnlinkedMentionsSection(
    state: Mentions,
    navigation: ConnectionNavigation,
    toggle: () -> Unit,
    link: ((MentionRow, Int) -> Unit)?
) {
    if (state.rows.isNotEmpty()) {
        val expanded = state.expanded
        val description =
            stringResource(if (expanded) R.string.notes_state_expanded else R.string.notes_state_collapsed)
        Row(
            Modifier.fillMaxWidth().heightIn(min = Tokens.Size.minimumHitArea)
                .clickable(role = Role.Button, onClick = toggle)
                .semantics { stateDescription = description },
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                pluralStringResource(R.plurals.connections_unlinked, state.rows.size, state.rows.size),
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.secondary.color,
                modifier = Modifier.weight(1f).semantics { heading() }
            )
            Text(
                stringResource(if (expanded) R.string.connections_hide else R.string.connections_review_action),
                color = Tokens.Text.tint.color,
                style = Tokens.Typography.label.style
            )
        }
        if (expanded) {
            for (row in state.rows) MentionSource(row, navigation, state.pending, link)
        }
    }
    if (state.changed) Text(stringResource(R.string.connections_changed), color = Tokens.Text.secondary.color)
    state.readFailure?.let { ErrorNotice(error = it) }
    state.failure?.let { ErrorNotice(error = it) }
}

@Composable
private fun MentionSource(
    row: MentionRow,
    navigation: ConnectionNavigation,
    pending: Boolean,
    link: ((MentionRow, Int) -> Unit)?
) {
    val source = row.source
    val day = if (source.sourceKind == "journal") {
        source.sourceDate?.let(JournalLink::dateFromWikiTarget) ?: JournalLink.dateFromWikiTarget(source.sourceTitle)
            ?: JournalLink.dateFromJournalId(source.sourceId)
    } else {
        null
    }
    SourceRow(source.sourceId, source.sourceTitle, day, navigation)
    source.mentions.forEachIndexed { index, mention ->
        Row(
            Modifier.fillMaxWidth().padding(start = Tokens.Space.medium),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                stringResource(R.string.connections_quote, mention),
                style = Tokens.Typography.caption.style,
                color = Tokens.Text.secondary.color,
                modifier = Modifier.weight(1f)
            )
            if (link != null && source.sourceKind == "note") {
                val label = stringResource(R.string.connections_link_label, mention)
                TextButton(
                    onClick = { link(row, index) },
                    enabled = !pending && index in row.spots.indices,
                    modifier = Modifier.semantics { contentDescription = label }
                ) {
                    Text(stringResource(R.string.connections_link))
                }
            }
        }
    }
}
