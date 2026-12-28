package com.memrynote.app.features.notes

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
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
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.BackNavigationIcon
import com.memrynote.app.design.Chip
import com.memrynote.app.design.EmptyState
import com.memrynote.app.design.FilterField
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.calmSpec
import com.memrynote.core.BookmarkEntry
import com.memrynote.core.TagSummary
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.time.format.FormatStyle
import java.util.Locale

object NotesShortcutsLimit {
    const val ROOT = 10
}

object BookmarkDisplay {
    fun journalTitle(date: String, locale: Locale = Locale.getDefault()): String = try {
        LocalDate.parse(date).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.LONG).withLocale(locale))
    } catch (_: DateTimeParseException) {
        date
    }

    fun title(bookmark: BookmarkEntry, locale: Locale = Locale.getDefault()): String =
        bookmark.journalDate?.let { journalTitle(it, locale) }
            ?: if (bookmark.itemType == "tag") {
                "#${bookmark.title ?: bookmark.itemId}"
            } else {
                bookmark.title.orEmpty()
            }

    @Composable
    fun icon(itemType: String): ImageVector = when (itemType) {
        "journal" -> MemryIcons.calendar
        "task" -> MemryIcons.tasks
        "folder" -> MemryIcons.folder
        "tag" -> MemryIcons.tag
        else -> MemryIcons.notes
    }
}

private const val CHEVRON_OPEN_DEGREES = 90f
private val SECTION_CHEVRON_SIZE = 16.dp

@Composable
fun ShortcutsTitleRow(
    title: String,
    isCollapsed: Boolean,
    onToggle: () -> Unit,
    modifier: Modifier = Modifier,
    tag: String = ""
) {
    val rotation by animateFloatAsState(
        targetValue = if (isCollapsed) 0f else CHEVRON_OPEN_DEGREES,
        animationSpec = calmSpec(Tokens.Motion.FAST),
        label = "section-chevron"
    )
    val stateText =
        if (isCollapsed) {
            stringResource(R.string.notes_state_collapsed)
        } else {
            stringResource(R.string.notes_state_expanded)
        }
    Row(
        modifier =
            modifier
                .fillMaxWidth()
                .heightIn(min = Tokens.Size.minimumHitArea)
                .clickable(role = Role.Button, onClick = onToggle)
                .padding(start = Tokens.Space.inset, end = Tokens.Space.inset, top = Tokens.Space.medium)
                .semantics(mergeDescendants = true) {
                    heading()
                    stateDescription = stateText
                }
                .then(if (tag.isNotEmpty()) Modifier.testTag(tag) else Modifier),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
    ) {
        Text(
            text = title,
            style = Tokens.Typography.caption.style.copy(fontWeight = FontWeight.SemiBold),
            color = Tokens.Text.secondary.color
        )
        Icon(
            imageVector = MemryIcons.chevronForward,
            contentDescription = null,
            tint = Tokens.Text.tertiary.color,
            modifier = Modifier.size(SECTION_CHEVRON_SIZE).rotate(rotation)
        )
        Spacer(modifier = Modifier.weight(1f))
    }
}

@Composable
fun ShowAllRow(title: String, onClick: () -> Unit, modifier: Modifier = Modifier, tag: String = "") {
    Row(
        modifier =
            modifier
                .fillMaxWidth()
                .heightIn(min = Tokens.Size.minimumHitArea)
                .clickable(role = Role.Button, onClick = onClick)
                .padding(horizontal = Tokens.Space.inset)
                .then(if (tag.isNotEmpty()) Modifier.testTag(tag) else Modifier),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Text(
            text = title,
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color
        )
        Icon(
            imageVector = MemryIcons.chevronForward,
            contentDescription = null,
            tint = Tokens.Text.tertiary.color,
            modifier = Modifier.size(SECTION_CHEVRON_SIZE)
        )
    }
}

@Suppress("LongParameterList")
@Composable
fun BookmarkRow(
    bookmark: BookmarkEntry,
    onOpenNote: (String) -> Unit,
    onOpenFolder: (String) -> Unit,
    onOpenTag: (String) -> Unit,
    onOpenJournalDay: (String) -> Unit,
    onOpenTask: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val locale = LocalLocale.current.platformLocale
    val rawTitle = remember(bookmark, locale) { BookmarkDisplay.title(bookmark, locale) }
    val displayTitle = rawTitle.ifEmpty { stringResource(R.string.notes_bookmark_untitled) }
    Box(
        modifier =
            modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Space.small)
                .clickable(role = Role.Button) {
                    when (bookmark.itemType) {
                        "note" -> onOpenNote(bookmark.itemId)
                        "folder" -> onOpenFolder(bookmark.itemId)
                        "tag" -> onOpenTag(bookmark.itemId)
                        "journal" -> bookmark.journalDate?.let(onOpenJournalDay)
                        else -> onOpenTask(bookmark.itemId)
                    }
                }
                .testTag("bookmark.row.${bookmark.id}")
    ) {
        TreeRowLabel(
            depth = 0,
            disclosure = null,
            emoji = bookmark.emoji,
            iconColor = bookmark.iconColor,
            fallbackIcon = BookmarkDisplay.icon(bookmark.itemType),
            iconTint = Tokens.Text.tertiary.color,
            title = displayTitle,
            isPlaceholderTitle = rawTitle.isEmpty(),
            isEmphasized = false
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TagsChipFlow(tags: List<TagSummary>, onOpenTag: (String) -> Unit, modifier: Modifier = Modifier) {
    FlowRow(
        modifier = modifier.fillMaxWidth().padding(horizontal = Tokens.Space.inset, vertical = Tokens.Space.tight),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
    ) {
        for (tag in tags) {
            val count = tag.noteCount.toInt()
            val description = pluralStringResource(R.plurals.notes_tag_a11y_count, count, tag.name, count)
            Box(
                modifier =
                    Modifier
                        .heightIn(min = Tokens.Size.minimumHitArea)
                        .clickable(role = Role.Button) { onOpenTag(tag.name) }
                        .semantics(mergeDescendants = true) { contentDescription = description }
                        .testTag("notes.tagChip.${tag.name}"),
                contentAlignment = Alignment.CenterStart
            ) {
                Chip(
                    text = tag.name,
                    color = Tokens.Palette.color(tag.color, tag = tag.name),
                    symbol = "#"
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList")
@Composable
fun BookmarkListScreen(
    bookmarks: List<BookmarkEntry>,
    onRefresh: () -> Unit,
    onBack: () -> Unit,
    onOpenNote: (String) -> Unit,
    onOpenFolder: (String) -> Unit,
    onOpenTag: (String) -> Unit,
    onOpenJournalDay: (String) -> Unit,
    onOpenTask: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val locale = LocalLocale.current.platformLocale
    var query by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(Unit) { onRefresh() }

    val filtered =
        remember(bookmarks, query, locale) {
            if (query.isEmpty()) {
                bookmarks
            } else {
                bookmarks.filter { BookmarkDisplay.title(it, locale).contains(query, ignoreCase = true) }
            }
        }

    Scaffold(
        modifier = modifier.fillMaxSize().testTag("notes.bookmarksScreen"),
        containerColor = Tokens.Canvas.background.color,
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        text = stringResource(R.string.notes_section_bookmarks),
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
                placeholder = stringResource(R.string.notes_bookmarks_search_placeholder),
                modifier =
                    Modifier
                        .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small)
                        .testTag("notes.bookmarks.filter")
            )
            BookmarkListBody(
                bookmarks = bookmarks,
                filtered = filtered,
                query = query,
                onOpenNote = onOpenNote,
                onOpenFolder = onOpenFolder,
                onOpenTag = onOpenTag,
                onOpenJournalDay = onOpenJournalDay,
                onOpenTask = onOpenTask
            )
        }
    }
}

@Suppress("LongParameterList")
@Composable
private fun BookmarkListBody(
    bookmarks: List<BookmarkEntry>,
    filtered: List<BookmarkEntry>,
    query: String,
    onOpenNote: (String) -> Unit,
    onOpenFolder: (String) -> Unit,
    onOpenTag: (String) -> Unit,
    onOpenJournalDay: (String) -> Unit,
    onOpenTask: (String) -> Unit
) {
    when {
        bookmarks.isEmpty() -> {
            EmptyState(
                icon = MemryIcons.bookmark,
                title = stringResource(R.string.notes_bookmarks_empty_title),
                body = stringResource(R.string.notes_bookmarks_empty_body)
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
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(bottom = Tokens.Space.screenBlock)
            ) {
                items(items = filtered, key = { it.id }) { bookmark ->
                    BookmarkRow(
                        bookmark = bookmark,
                        onOpenNote = onOpenNote,
                        onOpenFolder = onOpenFolder,
                        onOpenTag = onOpenTag,
                        onOpenJournalDay = onOpenJournalDay,
                        onOpenTask = onOpenTask
                    )
                }
            }
        }
    }
}
