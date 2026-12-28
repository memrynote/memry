package com.memrynote.app.features.folders

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import com.memrynote.app.R
import com.memrynote.app.core.text.NameOrder
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.notes.BrowseSort
import com.memrynote.app.features.notes.NoteRowStyle
import com.memrynote.core.NoteSummary
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit

enum class FolderNoteGrouping(val raw: String, @param:StringRes val labelRes: Int) {
    NONE("none", R.string.folders_group_none),
    DATE("date", R.string.folders_group_date);

    companion object {
        val DEFAULT: FolderNoteGrouping = NONE
        private val byRaw: Map<String, FolderNoteGrouping> = entries.associateBy { it.raw }

        fun fromRaw(raw: String?): FolderNoteGrouping = raw?.let { byRaw[it] } ?: DEFAULT
    }
}

enum class FolderDateBucket(@param:StringRes val titleRes: Int) {
    TODAY(R.string.folders_bucket_today),
    YESTERDAY(R.string.folders_bucket_yesterday),
    PREVIOUS_WEEK(R.string.folders_bucket_previous_week),
    PREVIOUS_MONTH(R.string.folders_bucket_previous_month),
    OLDER(R.string.folders_bucket_older),
    UNDATED(R.string.folders_bucket_undated)
}

data class FolderNoteGroup(val bucket: FolderDateBucket, val notes: List<NoteSummary>) {
    val id: Int
        get() = bucket.ordinal

    companion object {
        private const val PREVIOUS_WEEK_MAX_DAYS = 7L
        private const val PREVIOUS_MONTH_MAX_DAYS = 30L

        fun group(
            notes: List<NoteSummary>,
            sort: BrowseSort,
            now: Instant = Instant.now(),
            zoneId: ZoneId = ZoneId.systemDefault(),
            nameComparator: Comparator<String> = NameOrder.finder
        ): List<FolderNoteGroup> {
            val sorted = sort.sorted(notes, nameComparator)
            val usesCreated = sort == BrowseSort.CREATED_NEWEST || sort == BrowseSort.CREATED_OLDEST
            val today = now.atZone(zoneId).toLocalDate()
            val buckets = LinkedHashMap<FolderDateBucket, MutableList<NoteSummary>>()
            for (note in sorted) {
                val instantMs = if (usesCreated) note.createdAt else note.modifiedAt
                val bucket =
                    if (instantMs != null) {
                        val date = Instant.ofEpochMilli(instantMs).atZone(zoneId).toLocalDate()
                        bucketFor(date, today)
                    } else {
                        FolderDateBucket.UNDATED
                    }
                buckets.getOrPut(bucket) { ArrayList() }.add(note)
            }
            val oldestFirst = sort == BrowseSort.MODIFIED_OLDEST || sort == BrowseSort.CREATED_OLDEST
            val ordered =
                FolderDateBucket.entries.filter { it != FolderDateBucket.UNDATED }.let { list ->
                    if (oldestFirst) list.asReversed() else list
                } + FolderDateBucket.UNDATED
            return ordered.mapNotNull { bucket ->
                buckets[bucket]?.let { FolderNoteGroup(bucket = bucket, notes = it) }
            }
        }

        private fun bucketFor(date: LocalDate, today: LocalDate): FolderDateBucket {
            val days = maxOf(0L, ChronoUnit.DAYS.between(date, today))
            return when {
                days == 0L -> FolderDateBucket.TODAY
                days == 1L -> FolderDateBucket.YESTERDAY
                days <= PREVIOUS_WEEK_MAX_DAYS -> FolderDateBucket.PREVIOUS_WEEK
                days <= PREVIOUS_MONTH_MAX_DAYS -> FolderDateBucket.PREVIOUS_MONTH
                else -> FolderDateBucket.OLDER
            }
        }
    }
}

@Suppress("LongParameterList")
@Composable
fun FolderViewMenu(
    sort: BrowseSort,
    grouping: FolderNoteGrouping,
    rowStyle: NoteRowStyle,
    onSelectSort: (BrowseSort) -> Unit,
    onSelectGrouping: (FolderNoteGrouping) -> Unit,
    onSelectRowStyle: (NoteRowStyle) -> Unit,
    modifier: Modifier = Modifier
) {
    var expanded by remember { mutableStateOf(false) }
    Box(modifier = modifier) {
        IconButton(
            onClick = { expanded = true },
            modifier =
                Modifier
                    .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                    .testTag("folder.viewMenu")
        ) {
            Icon(
                imageVector = MemryIcons.tune,
                contentDescription = stringResource(R.string.folders_view_options),
                tint = Tokens.Text.primary.color
            )
        }
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            containerColor = Tokens.Canvas.surface.color
        ) {
            MenuRadioGroup(
                header = stringResource(R.string.folders_sort_by),
                options = BrowseSort.entries,
                selected = sort,
                label = { stringResource(it.labelRes) },
                tag = { "folder.sort.${it.raw}" },
                onSelect = {
                    expanded = false
                    onSelectSort(it)
                }
            )
            HorizontalDivider(color = Tokens.Line.border.color)
            MenuRadioGroup(
                header = stringResource(R.string.folders_group_by),
                options = FolderNoteGrouping.entries,
                selected = grouping,
                label = { stringResource(it.labelRes) },
                tag = { "folder.group.${it.raw}" },
                onSelect = {
                    expanded = false
                    onSelectGrouping(it)
                }
            )
            HorizontalDivider(color = Tokens.Line.border.color)
            MenuRadioGroup(
                header = stringResource(R.string.notes_row_style_header),
                options = NoteRowStyle.entries,
                selected = rowStyle,
                label = { stringResource(it.labelRes) },
                tag = { "folder.rowStyle.${it.raw}" },
                onSelect = {
                    expanded = false
                    onSelectRowStyle(it)
                }
            )
        }
    }
}

@Suppress("LongParameterList")
@Composable
private fun <T> MenuRadioGroup(
    header: String,
    options: List<T>,
    selected: T,
    label: @Composable (T) -> String,
    tag: (T) -> String,
    onSelect: (T) -> Unit
) {
    Text(
        text = header,
        style = Tokens.Typography.caption.style,
        color = Tokens.Text.secondary.color,
        modifier = Modifier.padding(horizontal = Tokens.Space.inset, vertical = Tokens.Space.small)
    )
    for (option in options) {
        DropdownMenuItem(
            text = {
                Text(
                    text = label(option),
                    style = Tokens.Typography.body.style,
                    color = Tokens.Text.primary.color
                )
            },
            leadingIcon = { RadioButton(selected = option == selected, onClick = null) },
            onClick = { onSelect(option) },
            modifier = Modifier.testTag(tag(option))
        )
    }
}
