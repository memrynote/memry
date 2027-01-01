package com.memrynote.app.features.tasks.kanban

import android.content.ClipData
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.draganddrop.dragAndDropSource
import androidx.compose.foundation.draganddrop.dragAndDropTarget
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Card
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draganddrop.DragAndDropEvent
import androidx.compose.ui.draganddrop.DragAndDropTarget
import androidx.compose.ui.draganddrop.DragAndDropTransferData
import androidx.compose.ui.draganddrop.toAndroidDragEvent
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.list.TaskListTitleHeader
import com.memrynote.app.features.tasks.store.BoardColumn
import com.memrynote.app.features.tasks.store.BoardTarget
import com.memrynote.app.features.tasks.store.TaskDates
import com.memrynote.app.features.tasks.store.TaskMeta
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.addCard
import com.memrynote.app.features.tasks.store.boardBuckets
import com.memrynote.app.features.tasks.store.boardMode
import com.memrynote.app.features.tasks.store.cards
import com.memrynote.app.features.tasks.store.columns
import com.memrynote.app.features.tasks.store.meta
import com.memrynote.app.features.tasks.store.moveCard
import com.memrynote.app.features.tasks.store.requestComplete
import com.memrynote.app.features.tasks.store.requestDelete
import com.memrynote.app.features.tasks.ui.TaskMetaLine
import com.memrynote.app.features.tasks.ui.TaskPriorityIcon
import com.memrynote.app.features.tasks.ui.TaskProjectDot
import com.memrynote.core.TaskItem
import kotlinx.coroutines.launch

private const val DONE_LIMIT = 5
private const val LARGE_FONT = 1.3f
private const val LARGE_LINES = 6
private const val TITLE_LINES = 3

private data class DragCard(val id: String)

@Composable
fun TaskBoard(
    store: TasksStore,
    scope: () -> Unit,
    projects: () -> Unit,
    open: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val view by store.view.collectAsStateWithLifecycle()
    val data by store.data.collectAsStateWithLifecycle()
    val failure by store.failure.collectAsStateWithLifecycle()
    val mode = view.boardMode(data)
    val columns = remember(view, data.version) { view.columns(data) }
    var buckets by remember(mode, data.version) { mutableStateOf<Map<String, String>>(emptyMap()) }
    LaunchedEffect(mode, data.version) {
        if (mode == "dueDate") buckets = store.boardBuckets()
    }
    val cards = remember(view, data.version, buckets) { view.cards(data, buckets, store.today()) }
    Column(modifier.fillMaxSize().testTag("tasks.kanban")) {
        TaskListTitleHeader(store, scope, projects, Modifier.padding(horizontal = Tokens.Space.screenInline))
        failure?.let { ErrorNotice(error = it) }
        if (columns.isNotEmpty()) {
            key(mode, view.projectId) {
                val pager = rememberPagerState { columns.size }
                val animation = rememberCoroutineScope()
                HorizontalPager(
                    state = pager,
                    modifier = Modifier.weight(1f),
                    contentPadding = PaddingValues(start = 16.dp, end = 72.dp),
                    pageSpacing = 12.dp,
                    beyondViewportPageCount = 1,
                    key = { columns[it].id }
                ) { index ->
                    val column = columns[index]
                    Lane(store, column, cards[column.id].orEmpty(), columns, open) { id, target ->
                        store.launchAction { moveCard(id, target, buckets) }
                    }
                }
                LazyRow(Modifier.align(Alignment.CenterHorizontally)) {
                    items(columns.size) { index ->
                        val name = columns[index].title.resolve()
                        val color = if (pager.currentPage == index) Tokens.Tint.base else Tokens.Line.border
                        IconButton(
                            onClick = { animation.launch { pager.animateScrollToPage(index) } },
                            modifier = Modifier.semantics { contentDescription = "${index + 1}/${columns.size} $name" }
                        ) { Box(Modifier.size(8.dp).background(color.color, CircleShape)) }
                    }
                }
            }
        }
    }
}

@Suppress("LongParameterList", "LongMethod", "CyclomaticComplexMethod")
@Composable
private fun Lane(
    store: TasksStore,
    column: BoardColumn,
    tasks: List<TaskItem>,
    columns: List<BoardColumn>,
    open: (String) -> Unit,
    move: (String, BoardColumn) -> Unit
) {
    var hover by remember { mutableStateOf(false) }
    val drop by rememberUpdatedState(move)
    val target = remember(column) {
        object : DragAndDropTarget {
            override fun onEntered(event: DragAndDropEvent) {
                hover = true
            }

            override fun onExited(event: DragAndDropEvent) {
                hover = false
            }

            override fun onEnded(event: DragAndDropEvent) {
                hover = false
            }

            override fun onDrop(event: DragAndDropEvent): Boolean {
                val card = event.toAndroidDragEvent().localState as? DragCard ?: return false
                drop(card.id, column)
                return true
            }
        }
    }
    var adding by rememberSaveable { mutableStateOf(false) }
    var expanded by rememberSaveable { mutableStateOf(false) }
    val list = rememberLazyListState()
    val visible = if (column.done && !expanded) tasks.take(DONE_LIMIT) else tasks
    val name = column.title.resolve()
    Column(
        Modifier.fillMaxSize().testTag("tasks.kanban.column.${column.id}")
            .background(Tokens.Canvas.surface.color)
            .border(1.dp, if (hover) Tokens.Tint.base.color else Tokens.Line.border.color)
            .dragAndDropTarget({ column.acceptsMove && it.toAndroidDragEvent().localState is DragCard }, target)
            .padding(Tokens.Space.small)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            TaskProjectDot(column.color)
            Text("$name · ${tasks.size}", Modifier.weight(1f).padding(Tokens.Space.small))
            if (column.acceptsAdd) {
                IconButton(onClick = { adding = true }) {
                    Icon(MemryIcons.add, stringResource(R.string.tasks_board_add, name))
                }
            }
        }
        if (hover) Text(stringResource(R.string.tasks_board_drop))
        LazyColumn(state = list, verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)) {
            if (tasks.isEmpty() && !adding) item { EmptyColumn(column) }
            items(visible, key = { it.id }) { task ->
                BoardCard(store, task, column, columns, open) { move(task.id, it) }
            }
            if (column.done && tasks.size > DONE_LIMIT) {
                item {
                    val extra = tasks.size - DONE_LIMIT
                    TextButton(onClick = { expanded = !expanded }) {
                        Text(
                            if (expanded) {
                                stringResource(R.string.tasks_board_fewer)
                            } else {
                                pluralStringResource(R.plurals.tasks_board_more, extra, extra)
                            }
                        )
                    }
                }
            }
            if (adding) {
                item(key = "add") {
                    AddCard { title ->
                        adding = false
                        if (title.isNotBlank()) store.launchAction { addCard(title, column) }
                    }
                }
            }
        }
    }
    LaunchedEffect(adding) {
        if (adding) list.scrollToItem(visible.size)
    }
}

@Composable
private fun EmptyColumn(column: BoardColumn) {
    val label = when {
        column.done -> R.string.tasks_board_done
        column.target is BoardTarget.Due -> R.string.tasks_board_scheduled
        else -> R.string.tasks_board_empty
    }
    Text(stringResource(label), color = Tokens.Text.secondary.color)
}

@Composable
private fun AddCard(submit: (String) -> Unit) {
    var title by rememberSaveable { mutableStateOf("") }
    var focused by remember { mutableStateOf(false) }
    val focus = remember { FocusRequester() }
    fun finish() {
        if (focused) {
            focused = false
            val submitted = title
            title = ""
            submit(submitted)
        }
    }
    OutlinedTextField(
        value = title,
        onValueChange = { title = it },
        singleLine = true,
        label = { Text(stringResource(R.string.tasks_board_title)) },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { finish() }),
        modifier = Modifier.focusRequester(focus).onFocusChanged { if (it.isFocused) focused = true else finish() }
    )
    LaunchedEffect(Unit) { focus.requestFocus() }
}

@Suppress("LongParameterList", "LongMethod")
@Composable
private fun BoardCard(
    store: TasksStore,
    task: TaskItem,
    column: BoardColumn,
    columns: List<BoardColumn>,
    open: (String) -> Unit,
    move: (BoardColumn) -> Unit
) {
    var menu by remember { mutableStateOf(false) }
    val targets = columns.filter { it != column && it.acceptsMove }
    val actions = targets.map { target ->
        CustomAccessibilityAction(stringResource(R.string.tasks_board_move, target.title.resolve())) {
            move(target)
            true
        }
    }
    Card(
        Modifier.fillMaxWidth().testTag("tasks.kanban.card.${task.id}")
            .clickable { open(task.id) }
            .dragAndDropSource { _ ->
                DragAndDropTransferData(ClipData.newPlainText("task", task.id), localState = DragCard(task.id))
            }
            // The platform drag detector consumes taps too. Observe a short release before it,
            // without consuming the press needed to start a long-press drag.
            .pointerInput(task.id) {
                awaitEachGesture {
                    awaitFirstDown()
                    val up = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                        waitForUpOrCancellation()
                    }
                    if (up != null) {
                        up.consume()
                        open(task.id)
                    }
                }
            }
            .semantics { customActions = actions }
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                task.title,
                Modifier.weight(1f).padding(Tokens.Space.small),
                maxLines = if (LocalDensity.current.fontScale >= LARGE_FONT) LARGE_LINES else TITLE_LINES,
                overflow = TextOverflow.Ellipsis
            )
            if (column.target !is BoardTarget.Priority) TaskPriorityIcon(task.priority)
            Box {
                IconButton(onClick = { menu = true }) { Icon(MemryIcons.moreVert, task.title) }
                DropdownMenu(menu, { menu = false }) {
                    for ((index, action) in actions.withIndex()) {
                        DropdownMenuItem(text = { Text(action.label) }, onClick = {
                            menu = false
                            move(targets[index])
                        })
                    }
                    DropdownMenuItem(
                        text = {
                            val label = if (task.isDone) R.string.tasks_row_reopen else R.string.tasks_row_complete
                            Text(stringResource(label))
                        },
                        onClick = {
                            menu = false
                            store.launchAction { requestComplete(task) }
                        }
                    )
                    DropdownMenuItem(text = { Text(stringResource(R.string.tasks_row_delete)) }, onClick = {
                        menu = false
                        store.launchAction { requestDelete(task) }
                    })
                }
            }
        }
        if (task.isDone) {
            TaskDates.relativeEdited(task.completedAt, store.clock())?.let {
                Text(stringResource(R.string.tasks_board_completed, it), Modifier.padding(Tokens.Space.small))
            }
        } else {
            val context = TaskMeta.Context(
                omitsDay = column.target is BoardTarget.Due,
                showsProject = column.target !is BoardTarget.Project
            )
            TaskMetaLine(store.meta(task, context), Modifier.padding(Tokens.Space.small))
        }
    }
}
