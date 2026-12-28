package com.memrynote.app.features.notes.tags

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import com.memrynote.app.R
import com.memrynote.app.design.BackNavigationIcon
import com.memrynote.app.design.Chip
import com.memrynote.app.design.EmptyState
import com.memrynote.app.design.FilterField
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.core.TagSummary
import java.text.NumberFormat

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongMethod")
@Composable
fun TagListScreen(
    tags: List<TagSummary>,
    onRefresh: () -> Unit,
    onBack: () -> Unit,
    onOpenTag: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val locale = LocalLocale.current.platformLocale
    var query by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(Unit) { onRefresh() }

    val filtered =
        remember(tags, query) {
            if (query.isEmpty()) tags else tags.filter { it.name.contains(query, ignoreCase = true) }
        }

    Scaffold(
        modifier = modifier.fillMaxSize().testTag("tags.listScreen"),
        containerColor = Tokens.Canvas.background.color,
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        text = stringResource(R.string.notes_section_tags),
                        style = Tokens.Typography.screenTitle.style,
                        color = Tokens.Text.primary.color
                    )
                },
                navigationIcon = { BackNavigationIcon(onClick = onBack) },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = Tokens.Canvas.background.color)
            )
        }
    ) { innerPadding ->
        Column(modifier = Modifier.fillMaxSize().padding(innerPadding)) {
            FilterField(
                query = query,
                onQueryChange = { query = it },
                placeholder = stringResource(R.string.tags_search_placeholder),
                modifier =
                    Modifier
                        .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small)
                        .testTag("tags.list.filter")
            )
            when {
                tags.isEmpty() -> {
                    EmptyState(
                        icon = MemryIcons.tag,
                        title = stringResource(R.string.tags_empty_title),
                        body = stringResource(R.string.tags_empty_body)
                    )
                }

                filtered.isEmpty() -> {
                    EmptyState(
                        icon = MemryIcons.search,
                        title = stringResource(R.string.notes_search_no_results_title, query),
                        body = stringResource(R.string.notes_search_no_results_body)
                    )
                }

                else -> {
                    LazyColumn(
                        modifier = Modifier.fillMaxSize().testTag("tags.list"),
                        contentPadding = PaddingValues(bottom = Tokens.Space.screenBlock)
                    ) {
                        items(items = filtered, key = { it.name }) { tag ->
                            val count = tag.noteCount.toInt()
                            val countText = remember(count, locale) {
                                NumberFormat.getIntegerInstance(locale).format(count)
                            }
                            val description =
                                pluralStringResource(R.plurals.notes_tag_a11y_count, count, tag.name, count)
                            Row(
                                modifier =
                                    Modifier
                                        .fillMaxWidth()
                                        .heightIn(min = Tokens.Size.minimumHitArea)
                                        .clickable(role = Role.Button) { onOpenTag(tag.name) }
                                        .padding(horizontal = Tokens.Space.inset)
                                        .semantics(mergeDescendants = true) { contentDescription = description }
                                        .testTag("tags.row.${tag.name}"),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small)
                            ) {
                                Chip(
                                    text = tag.name,
                                    color = Tokens.Palette.color(tag.color, tag = tag.name),
                                    symbol = "#"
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
                }
            }
        }
    }
}
