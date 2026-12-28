package com.memrynote.app.app

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.staticCompositionLocalOf
import kotlin.math.abs
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

val LocalLaunchSnapshot = staticCompositionLocalOf<LaunchSnapshot?> { null }

private const val SCROLL_RESTORE_PRE_READY_TIMEOUT_MS = 20_000L
private const val SCROLL_RESTORE_POST_READY_TIMEOUT_MS = 2_000L
private const val SCROLL_RESTORE_TOLERANCE_PX = 2

private data class ScrollLayoutTick(val totalItems: Int, val contentSpan: Int, val interacting: Boolean)

@Composable
fun rememberRestoredLazyListState(
    name: String,
    ready: Boolean = true,
    snapshot: LaunchSnapshot? = LocalLaunchSnapshot.current
): LazyListState {
    val listState = rememberLazyListState()
    val currentReady by rememberUpdatedState(ready)
    var restored by remember(name, snapshot) { mutableStateOf(false) }

    LaunchedEffect(name, snapshot) {
        val saved = snapshot?.scroll(name)
        if (saved == null) {
            restored = true
            return@LaunchedEffect
        }
        val interactedBeforeReady =
            withTimeoutOrNull(SCROLL_RESTORE_PRE_READY_TIMEOUT_MS) {
                snapshotFlow { currentReady to listState.isScrollInProgress }
                    .first { (isReady, interacting) -> isReady || interacting }
                    .second
            }
        if (interactedBeforeReady == null || interactedBeforeReady) {
            restored = true
            return@LaunchedEffect
        }
        withTimeoutOrNull(SCROLL_RESTORE_POST_READY_TIMEOUT_MS) {
            snapshotFlow {
                val info = listState.layoutInfo
                val lastVisible = info.visibleItemsInfo.lastOrNull()
                ScrollLayoutTick(
                    totalItems = info.totalItemsCount,
                    contentSpan = (lastVisible?.offset ?: 0) + (lastVisible?.size ?: 0),
                    interacting = listState.isScrollInProgress
                )
            }.first { tick ->
                if (tick.interacting) {
                    true
                } else if (tick.totalItems > saved.index) {
                    listState.scrollToItem(saved.index, saved.offset)
                    listState.firstVisibleItemIndex == saved.index &&
                        abs(listState.firstVisibleItemScrollOffset - saved.offset) <= SCROLL_RESTORE_TOLERANCE_PX
                } else {
                    false
                }
            }
        }
        restored = true
    }

    LaunchedEffect(name, snapshot, restored, ready) {
        if (!restored || !ready || snapshot == null) return@LaunchedEffect
        snapshotFlow {
            ScrollAnchor(
                index = listState.firstVisibleItemIndex,
                offset = listState.firstVisibleItemScrollOffset
            )
        }.collect { anchor ->
            snapshot.setScroll(name, anchor)
        }
    }

    return listState
}

@Composable
fun rememberRestoredScrollState(name: String, snapshot: LaunchSnapshot? = LocalLaunchSnapshot.current): ScrollState {
    val scrollState = rememberScrollState()
    var restored by remember(name, snapshot) { mutableStateOf(false) }

    LaunchedEffect(name, snapshot) {
        val saved = snapshot?.scroll(name)
        if (saved == null) {
            restored = true
            return@LaunchedEffect
        }
        withTimeoutOrNull(SCROLL_RESTORE_POST_READY_TIMEOUT_MS) {
            val ready =
                snapshotFlow { scrollState.maxValue to scrollState.isScrollInProgress }
                    .first { (maxValue, interacting) -> interacting || maxValue >= saved.offset }
            if (!ready.second) {
                scrollState.scrollTo(saved.offset)
            }
        }
        restored = true
    }

    LaunchedEffect(name, snapshot, restored) {
        if (!restored || snapshot == null) return@LaunchedEffect
        snapshotFlow { ScrollAnchor(index = 0, offset = scrollState.value) }
            .collect { anchor ->
                snapshot.setScroll(name, anchor)
            }
    }

    return scrollState
}
