package com.memrynote.app.design

import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import sh.calvin.reorderable.ReorderableCollectionItemScope
import sh.calvin.reorderable.ReorderableColumn
import sh.calvin.reorderable.ReorderableItem
import sh.calvin.reorderable.ReorderableLazyListState
import sh.calvin.reorderable.ReorderableListItemScope
import sh.calvin.reorderable.rememberReorderableLazyListState

/**
 * Process-local wrapper around `sh.calvin.reorderable` so no other file in the
 * app imports the library directly.
 */
class ReorderState internal constructor(
    internal val delegate: ReorderableLazyListState,
    internal val haptic: HapticFeedback,
    internal val onDrop: () -> Unit,
    internal val didMove: () -> Boolean,
    internal val resetMove: () -> Unit
)

class ReorderItemScope internal constructor(
    private val delegate: ReorderableCollectionItemScope,
    private val state: ReorderState,
    private val enabled: Boolean
) {
    fun Modifier.reorderHandle(): Modifier = with(delegate) {
        this@reorderHandle.draggableHandle(
            enabled = enabled,
            onDragStarted = {
                state.resetMove()
                state.haptic.performHapticFeedback(HapticFeedbackType.LongPress)
            },
            onDragStopped = {
                if (state.didMove()) {
                    state.onDrop()
                }
            }
        )
    }

    fun Modifier.reorderOnLongPress(onLongPressWithoutMove: () -> Unit): Modifier = with(delegate) {
        this@reorderOnLongPress.longPressDraggableHandle(
            enabled = enabled,
            onDragStarted = {
                state.resetMove()
                state.haptic.performHapticFeedback(HapticFeedbackType.LongPress)
            },
            onDragStopped = {
                if (state.didMove()) {
                    state.onDrop()
                } else {
                    onLongPressWithoutMove()
                }
            }
        )
    }
}

@Composable
fun rememberReorderState(
    listState: LazyListState,
    onMove: (fromKey: Any, toKey: Any) -> Unit,
    onDrop: () -> Unit
): ReorderState {
    val haptic = LocalHapticFeedback.current
    val currentOnMove by rememberUpdatedState(onMove)
    val currentOnDrop by rememberUpdatedState(onDrop)
    val movedFlag = remember { BooleanArray(1) }
    val delegate =
        rememberReorderableLazyListState(listState) { from, to ->
            movedFlag[0] = true
            haptic.performHapticFeedback(HapticFeedbackType.SegmentFrequentTick)
            currentOnMove(from.key, to.key)
        }
    return remember(delegate, haptic) {
        ReorderState(
            delegate = delegate,
            haptic = haptic,
            onDrop = { currentOnDrop() },
            didMove = { movedFlag[0] },
            resetMove = { movedFlag[0] = false }
        )
    }
}

@Composable
fun LazyItemScope.ReorderItem(
    state: ReorderState,
    key: Any,
    enabled: Boolean = true,
    content: @Composable ReorderItemScope.(isDragging: Boolean) -> Unit
) {
    ReorderableItem(state.delegate, key = key, enabled = enabled) { isDragging ->
        val scope = remember(this, state, enabled) { ReorderItemScope(this, state, enabled) }
        scope.content(isDragging)
    }
}

class ReorderColumnItem internal constructor(
    private val delegate: ReorderableListItemScope,
    private val haptic: HapticFeedback,
    private val moved: BooleanArray
) {
    fun Modifier.reorderOnLongPress(onLongPressWithoutMove: () -> Unit): Modifier = with(delegate) {
        this@reorderOnLongPress.longPressDraggableHandle(
            onDragStarted = {
                moved[0] = false
                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
            },
            onDragStopped = { if (!moved[0]) onLongPressWithoutMove() }
        )
    }
}

@Composable
fun <T> ReorderColumn(
    items: List<T>,
    itemKey: (T) -> String,
    onSettle: (Int, Int) -> Unit,
    content: @Composable ReorderColumnItem.(Int, T, Boolean) -> Unit
) {
    val haptic = LocalHapticFeedback.current
    val moved = remember { booleanArrayOf(false) }
    ReorderableColumn(
        list = items,
        onSettle = onSettle,
        onMove = {
            moved[0] = true
            haptic.performHapticFeedback(HapticFeedbackType.SegmentFrequentTick)
        }
    ) { index, item, dragging ->
        key(itemKey(item)) {
            ReorderableItem {
                ReorderColumnItem(this, haptic, moved).content(index, item, dragging)
            }
        }
    }
}

fun Modifier.reorderAccessibilityActions(
    moveUpLabel: String,
    moveDownLabel: String,
    onMoveUp: (() -> Unit)?,
    onMoveDown: (() -> Unit)?
): Modifier = semantics {
    val actions = ArrayList<CustomAccessibilityAction>(2)
    if (onMoveUp != null) {
        actions.add(
            CustomAccessibilityAction(moveUpLabel) {
                onMoveUp()
                true
            }
        )
    }
    if (onMoveDown != null) {
        actions.add(
            CustomAccessibilityAction(moveDownLabel) {
                onMoveDown()
                true
            }
        )
    }
    if (actions.isNotEmpty()) {
        customActions = actions
    }
}
