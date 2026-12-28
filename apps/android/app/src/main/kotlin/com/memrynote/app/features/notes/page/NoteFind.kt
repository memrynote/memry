package com.memrynote.app.features.notes.page

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.core.Block
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

data class NoteMatch(val id: Int, val blockIndex: Int, val blockId: String?, val line: String)

object NoteFind {
    fun matches(query: String, blocks: List<Block>): List<NoteMatch> {
        val needle = query.trim()
        if (needle.isEmpty()) return emptyList()
        val out = ArrayList<NoteMatch>()
        for ((index, block) in blocks.withIndex()) {
            val line =
                if (block.inline.size == 1) {
                    block.inline[0].text
                } else {
                    block.inline.joinToString(separator = "") { it.text }
                }
            if (line.contains(needle, ignoreCase = true)) {
                out.add(NoteMatch(id = index, blockIndex = index, blockId = block.id, line = line))
            }
        }
        return out
    }
}

sealed interface FindTarget {
    data class Note(val id: String) : FindTarget

    data class JournalDay(val date: String) : FindTarget
}

class SearchFindRequests {
    data class Request(val target: FindTarget, val query: String)

    private val _pending = MutableStateFlow<Request?>(null)
    val pending: StateFlow<Request?> = _pending.asStateFlow()

    fun open(target: FindTarget, query: String) {
        val trimmed = query.trim()
        _pending.value = if (trimmed.isEmpty()) null else Request(target = target, query = trimmed)
    }

    fun clear() {
        _pending.value = null
    }

    fun take(target: FindTarget): String? {
        val current = _pending.value
        if (current == null || current.target != target) return null
        _pending.value = null
        return current.query
    }
}

sealed interface SearchFindOpening {
    data object Waiting : SearchFindOpening

    data object Top : SearchFindOpening

    data class Find(val query: String, val blockIndex: Int) : SearchFindOpening

    companion object {
        fun resolve(query: String, blocks: List<Block>, read: Boolean): SearchFindOpening = when {
            blocks.isEmpty() -> if (read) Top else Waiting
            else -> NoteFind.matches(query, blocks).firstOrNull()?.let { Find(query, it.blockIndex) } ?: Top
        }
    }
}

@Suppress("LongParameterList")
@Composable
fun FindBar(
    query: String,
    matchCount: Int,
    currentMatch: Int,
    onQueryChange: (String) -> Unit,
    onPrevious: () -> Unit,
    onNext: () -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier
) {
    val focusRequester = remember { FocusRequester() }
    LaunchedEffect(Unit) { focusRequester.requestFocus() }
    val hasMatches = matchCount > 0
    val hasQuery = query.trim().isNotEmpty()

    Column(
        modifier =
            modifier
                .fillMaxWidth()
                .background(Tokens.Canvas.background.color)
                .statusBarsPadding()
                .testTag("note.findBar")
    ) {
        Row(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Space.small, vertical = Tokens.Space.tight),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
        ) {
            FindQueryField(
                query = query,
                hasMatches = hasMatches,
                focusRequester = focusRequester,
                onQueryChange = onQueryChange,
                onNext = onNext,
                modifier = Modifier.weight(1f)
            )
            FindNavigationActions(
                hasMatches = hasMatches,
                currentMatch = currentMatch,
                matchCount = matchCount,
                onPrevious = onPrevious,
                onNext = onNext,
                onClose = onClose
            )
        }
        if (hasQuery && !hasMatches) {
            Text(
                text = stringResource(R.string.notes_find_no_matches),
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.secondary.color,
                modifier =
                    Modifier
                        .padding(horizontal = Tokens.Space.inset, vertical = Tokens.Space.small)
                        .testTag("note.find.empty")
            )
        }
        HorizontalDivider(thickness = Tokens.Size.hairline, color = Tokens.Line.border.color)
    }
}

@Suppress("LongParameterList")
@Composable
private fun FindQueryField(
    query: String,
    hasMatches: Boolean,
    focusRequester: FocusRequester,
    onQueryChange: (String) -> Unit,
    onNext: () -> Unit,
    modifier: Modifier = Modifier
) {
    val fieldLabel = stringResource(R.string.notes_find_placeholder)
    val fieldA11y = stringResource(R.string.notes_find_a11y_field)
    OutlinedTextField(
        value = query,
        onValueChange = onQueryChange,
        singleLine = true,
        placeholder = {
            Text(
                text = fieldLabel,
                style = Tokens.Typography.body.style,
                color = Tokens.Text.secondary.color
            )
        },
        textStyle = Tokens.Typography.body.style.copy(color = Tokens.Text.primary.color),
        colors =
            OutlinedTextFieldDefaults.colors(
                focusedBorderColor = Tokens.Line.focus.color,
                unfocusedBorderColor = Tokens.Line.border.color,
                focusedTextColor = Tokens.Text.primary.color,
                unfocusedTextColor = Tokens.Text.primary.color,
                cursorColor = Tokens.Text.primary.color
            ),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { if (hasMatches) onNext() }),
        modifier =
            modifier
                .focusRequester(focusRequester)
                .semantics { contentDescription = fieldA11y }
                .testTag("note.find.field")
    )
}

@Suppress("LongParameterList")
@Composable
private fun FindNavigationActions(
    hasMatches: Boolean,
    currentMatch: Int,
    matchCount: Int,
    onPrevious: () -> Unit,
    onNext: () -> Unit,
    onClose: () -> Unit
) {
    if (hasMatches) {
        Text(
            text = stringResource(R.string.notes_find_counter, currentMatch + 1, matchCount),
            style = Tokens.Typography.caption.style,
            color = Tokens.Text.secondary.color,
            modifier = Modifier.testTag("note.find.counter")
        )
    }
    IconButton(
        onClick = onPrevious,
        enabled = hasMatches,
        modifier =
            Modifier
                .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                .testTag("note.find.previous")
    ) {
        Icon(
            imageVector = MemryIcons.arrowUp,
            contentDescription = stringResource(R.string.notes_find_previous),
            tint = if (hasMatches) Tokens.Text.primary.color else Tokens.Text.tertiary.color
        )
    }
    IconButton(
        onClick = onNext,
        enabled = hasMatches,
        modifier =
            Modifier
                .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                .testTag("note.find.next")
    ) {
        Icon(
            imageVector = MemryIcons.arrowDown,
            contentDescription = stringResource(R.string.notes_find_next),
            tint = if (hasMatches) Tokens.Text.primary.color else Tokens.Text.tertiary.color
        )
    }
    IconButton(
        onClick = onClose,
        modifier =
            Modifier
                .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                .testTag("find.close")
    ) {
        Icon(
            imageVector = MemryIcons.close,
            contentDescription = stringResource(R.string.notes_find_close),
            tint = Tokens.Text.primary.color
        )
    }
}
