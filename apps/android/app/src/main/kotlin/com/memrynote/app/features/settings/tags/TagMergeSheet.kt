package com.memrynote.app.features.settings.tags

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.FilterField
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.StoredIcon
import com.memrynote.app.design.Tokens
import com.memrynote.core.TagItem
import java.text.NumberFormat

private val MERGE_LIST_MAX_HEIGHT = 420.dp

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList", "LongMethod")
@Composable
fun TagMergeSheet(
    source: TagItem,
    count: Int,
    tags: List<TagItem>,
    onMerge: (target: String) -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier
) {
    val locale = LocalLocale.current.platformLocale
    var query by rememberSaveable(source.name) { mutableStateOf("") }
    var confirmingTarget by rememberSaveable(source.name) { mutableStateOf<String?>(null) }

    val filtered =
        remember(tags, query) {
            if (query.isEmpty()) tags else tags.filter { it.name.contains(query, ignoreCase = true) }
        }

    MemrySheet(
        onDismissRequest = onDismiss,
        title = stringResource(R.string.tags_merge_title, source.name),
        modifier = modifier.testTag("tags.mergeSheet"),
        skipPartiallyExpanded = false
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            FilterField(
                query = query,
                onQueryChange = { query = it },
                placeholder = stringResource(R.string.tags_search_placeholder),
                modifier =
                    Modifier
                        .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small)
                        .testTag("tags.merge.filter")
            )
            Text(
                text = stringResource(R.string.tags_merge_into_header),
                style = Tokens.Typography.caption.style,
                color = Tokens.Text.secondary.color,
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.tight)
                        .semantics { heading() }
            )
            LazyColumn(
                modifier = Modifier.fillMaxWidth().heightIn(max = MERGE_LIST_MAX_HEIGHT)
            ) {
                items(items = filtered, key = { it.name }) { target ->
                    val targetCount = (target.notes + target.journals + target.tasks).toInt()
                    val countText = remember(targetCount, locale) {
                        NumberFormat.getIntegerInstance(locale).format(targetCount)
                    }
                    Row(
                        modifier =
                            Modifier
                                .fillMaxWidth()
                                .heightIn(min = Tokens.Size.minimumHitArea)
                                .clickable(role = Role.Button) { confirmingTarget = target.name }
                                .padding(horizontal = Tokens.Space.screenInline)
                                .testTag("tags.merge.target.${target.name}"),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
                    ) {
                        Box(
                            modifier =
                                Modifier
                                    .size(Tokens.Space.medium)
                                    .background(Tokens.Palette.color(target.color, tag = target.name), CircleShape)
                        )
                        if (target.icon != null) {
                            StoredIcon(value = target.icon)
                        }
                        Text(
                            text = "#${target.name}",
                            style = Tokens.Typography.body.style,
                            color = Tokens.Text.primary.color
                        )
                        Spacer(modifier = Modifier.weight(1f))
                        Text(
                            text = countText,
                            style = Tokens.Typography.caption.style.copy(fontFeatureSettings = "tnum"),
                            color = Tokens.Text.tertiary.color
                        )
                    }
                }
            }
            Text(
                text = pluralStringResource(R.plurals.tags_merge_footer, count, count, source.name),
                style = Tokens.Typography.caption.style,
                color = Tokens.Text.secondary.color,
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.medium)
            )
        }
    }

    val pending = confirmingTarget
    if (pending != null) {
        AlertDialog(
            onDismissRequest = { confirmingTarget = null },
            containerColor = Tokens.Canvas.background.color,
            title = {
                Text(
                    text = stringResource(R.string.tags_merge_confirm_title, source.name, pending),
                    style = Tokens.Typography.heading.style
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmingTarget = null
                        onMerge(pending)
                    },
                    modifier = Modifier.testTag("tags.merge.confirm")
                ) {
                    Text(
                        text = stringResource(R.string.tags_merge_confirm_action),
                        color = Tokens.Interaction.destructive.color
                    )
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmingTarget = null }) {
                    Text(text = stringResource(R.string.notes_dialog_cancel))
                }
            }
        )
    }
}
