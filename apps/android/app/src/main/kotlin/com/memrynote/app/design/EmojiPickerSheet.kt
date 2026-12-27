package com.memrynote.app.design

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import kotlinx.coroutines.launch

private const val SELECTED_TILE_ALPHA = 0.15f
private val PICKER_GRID_MAX_HEIGHT = 420.dp

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EmojiPickerSheet(
    current: String?,
    onChoose: (String?) -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    categoriesOverride: List<EmojiCategory>? = null
) {
    val context = LocalContext.current
    var loadedCategories by remember(categoriesOverride) {
        mutableStateOf(categoriesOverride ?: EmojiCatalog.cached().orEmpty())
    }
    LaunchedEffect(context, categoriesOverride) {
        loadedCategories = categoriesOverride ?: EmojiCatalog.load(context)
    }

    MemrySheet(
        onDismissRequest = onDismiss,
        title = stringResource(R.string.design_emoji_sheet_title),
        modifier = modifier,
        skipPartiallyExpanded = false,
        confirm = {
            TextButton(
                onClick = { onChoose(null) },
                enabled = current != null,
                modifier =
                    Modifier.sizeIn(
                        minWidth = Tokens.Size.minimumHitArea,
                        minHeight = Tokens.Size.minimumHitArea
                    )
            ) {
                Text(text = stringResource(R.string.design_emoji_remove))
            }
        }
    ) {
        EmojiPickerContent(
            current = current,
            categories = loadedCategories,
            onChoose = onChoose
        )
    }
}

@Composable
internal fun EmojiPickerContent(
    current: String?,
    categories: List<EmojiCategory>,
    onChoose: (String?) -> Unit,
    modifier: Modifier = Modifier
) {
    var query by remember { mutableStateOf("") }
    val trimmedQuery = query.trim()
    val hasQuery = trimmedQuery.isNotEmpty()
    val searchResults =
        remember(trimmedQuery, categories) {
            if (hasQuery) EmojiCatalog.search(trimmedQuery, categories) else emptyList()
        }
    val categoryOffsets = remember(categories) { buildCategoryHeaderOffsets(categories) }
    val gridState = rememberLazyGridState()
    val scope = rememberCoroutineScope()
    val reduceMotion = rememberReduceMotion()

    Column(modifier = modifier.fillMaxWidth()) {
        EmojiSearchField(query = query, onQueryChange = { query = it })
        EmojiGrid(
            gridState = gridState,
            hasQuery = hasQuery,
            trimmedQuery = trimmedQuery,
            searchResults = searchResults,
            categories = categories,
            current = current,
            onChoose = onChoose,
            modifier = Modifier.fillMaxWidth().weight(1f, fill = false).heightIn(max = PICKER_GRID_MAX_HEIGHT)
        )
        if (!hasQuery && categories.isNotEmpty()) {
            HorizontalDivider(thickness = Tokens.Size.hairline, color = Tokens.Line.border.color)
            EmojiCategoryBar(
                categories = categories,
                onSelectCategory = { categoryId ->
                    val targetIndex = categoryOffsets[categoryId] ?: return@EmojiCategoryBar
                    scope.launch {
                        if (reduceMotion) {
                            gridState.scrollToItem(targetIndex)
                        } else {
                            gridState.animateScrollToItem(targetIndex)
                        }
                    }
                }
            )
        }
    }
}

@Composable
private fun EmojiSearchField(query: String, onQueryChange: (String) -> Unit) {
    MemryTextField(
        value = query,
        onValueChange = onQueryChange,
        label = stringResource(R.string.design_emoji_search_placeholder),
        placeholder = stringResource(R.string.design_emoji_search_placeholder),
        modifier =
            Modifier.padding(
                horizontal = Tokens.Space.screenInline,
                vertical = Tokens.Space.small
            ),
        leadingIcon = {
            Icon(
                imageVector = MemryIcons.search,
                contentDescription = null,
                tint = Tokens.Text.secondary.color
            )
        },
        trailingIcon =
            if (query.isNotEmpty()) {
                {
                    IconButton(
                        onClick = { onQueryChange("") },
                        modifier =
                            Modifier.sizeIn(
                                minWidth = Tokens.Size.minimumHitArea,
                                minHeight = Tokens.Size.minimumHitArea
                            )
                    ) {
                        Icon(
                            imageVector = MemryIcons.close,
                            contentDescription = stringResource(R.string.design_emoji_clear_search),
                            tint = Tokens.Text.secondary.color
                        )
                    }
                }
            } else {
                null
            }
    )
}

@Suppress("LongParameterList")
@Composable
private fun EmojiGrid(
    gridState: LazyGridState,
    hasQuery: Boolean,
    trimmedQuery: String,
    searchResults: List<String>,
    categories: List<EmojiCategory>,
    current: String?,
    onChoose: (String?) -> Unit,
    modifier: Modifier = Modifier
) {
    LazyVerticalGrid(
        columns = GridCells.Adaptive(minSize = Tokens.Size.minimumHitArea),
        state = gridState,
        modifier = modifier,
        contentPadding = PaddingValues(horizontal = Tokens.Space.small, vertical = Tokens.Space.medium)
    ) {
        if (hasQuery) {
            emojiSearchItems(trimmedQuery, searchResults, current, onChoose)
        } else {
            emojiCategoryItems(categories, current, onChoose)
        }
    }
}

private fun LazyGridScope.emojiSearchItems(
    trimmedQuery: String,
    searchResults: List<String>,
    current: String?,
    onChoose: (String?) -> Unit
) {
    if (searchResults.isEmpty()) {
        item(span = { GridItemSpan(maxLineSpan) }) {
            Text(
                text = stringResource(R.string.design_emoji_no_results, trimmedQuery),
                style = Tokens.Typography.body.style,
                color = Tokens.Text.secondary.color,
                modifier = Modifier.fillMaxWidth().padding(Tokens.Space.screenInline)
            )
        }
    } else {
        items(items = searchResults, key = { it }) { emoji ->
            EmojiCell(emoji = emoji, selected = emoji == current, onClick = { onChoose(emoji) })
        }
    }
}

private fun LazyGridScope.emojiCategoryItems(
    categories: List<EmojiCategory>,
    current: String?,
    onChoose: (String?) -> Unit
) {
    for (category in categories) {
        item(key = "header_${category.id}", span = { GridItemSpan(maxLineSpan) }) {
            Text(
                text = stringResource(category.titleRes),
                style = Tokens.Typography.caption.style,
                color = Tokens.Text.secondary.color,
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Space.inset, vertical = Tokens.Space.small)
                        .semantics { heading() }
            )
        }
        items(items = category.entries, key = { "${category.id}_${it.emoji}" }) { entry ->
            EmojiCell(
                emoji = entry.emoji,
                selected = entry.emoji == current,
                onClick = { onChoose(entry.emoji) }
            )
        }
    }
}

@Composable
private fun EmojiCell(emoji: String, selected: Boolean, onClick: () -> Unit) {
    val background =
        if (selected) {
            Tokens.Text.secondary.color.copy(alpha = SELECTED_TILE_ALPHA)
        } else {
            Color.Transparent
        }
    Box(
        modifier =
            Modifier
                .sizeIn(
                    minWidth = Tokens.Size.minimumHitArea,
                    minHeight = Tokens.Size.minimumHitArea
                )
                .background(color = background, shape = RoundedCornerShape(Tokens.Radius.control))
                .clickable(role = Role.Button, onClick = onClick)
                .semantics(mergeDescendants = true) {
                    role = Role.Button
                    contentDescription = emoji
                },
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = emoji,
            style = Tokens.Typography.bodyHeadings[0].style
        )
    }
}

@Composable
private fun EmojiCategoryBar(categories: List<EmojiCategory>, onSelectCategory: (String) -> Unit) {
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = Tokens.Space.small, vertical = Tokens.Space.tight),
        horizontalArrangement = Arrangement.SpaceEvenly,
        verticalAlignment = Alignment.CenterVertically
    ) {
        for (category in categories) {
            val title = stringResource(category.titleRes)
            IconButton(
                onClick = { onSelectCategory(category.id) },
                modifier =
                    Modifier.sizeIn(
                        minWidth = Tokens.Size.minimumHitArea,
                        minHeight = Tokens.Size.minimumHitArea
                    )
            ) {
                Icon(
                    imageVector = MemryIcons.emojiCategory(category.id),
                    contentDescription = title,
                    tint = Tokens.Text.secondary.color
                )
            }
        }
    }
}

private fun buildCategoryHeaderOffsets(categories: List<EmojiCategory>): Map<String, Int> {
    val offsets = mutableMapOf<String, Int>()
    var index = 0
    for (category in categories) {
        offsets[category.id] = index
        index += 1 + category.entries.size
    }
    return offsets
}
