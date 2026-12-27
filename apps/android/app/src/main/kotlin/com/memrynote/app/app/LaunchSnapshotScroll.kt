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
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.staticCompositionLocalOf
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

val LocalLaunchSnapshot = staticCompositionLocalOf<LaunchSnapshot?> { null }

private const val SCROLL_RESTORE_TIMEOUT_MS = 2_000L

@Composable
fun rememberRestoredLazyListState(
    name: String,
    snapshot: LaunchSnapshot? = LocalLaunchSnapshot.current
): LazyListState {
    val listState = rememberLazyListState()
    var restored by remember(name, snapshot) { mutableStateOf(false) }

    LaunchedEffect(name, snapshot) {
        val saved = snapshot?.scroll(name)
        if (saved == null) {
            restored = true
            return@LaunchedEffect
        }
        withTimeoutOrNull(SCROLL_RESTORE_TIMEOUT_MS) {
            val ready =
                snapshotFlow { listState.layoutInfo.totalItemsCount to listState.isScrollInProgress }
                    .first { (count, interacting) -> interacting || count > saved.index }
            if (!ready.second) {
                listState.scrollToItem(saved.index, saved.offset)
            }
        }
        restored = true
    }

    LaunchedEffect(name, snapshot, restored) {
        if (!restored || snapshot == null) return@LaunchedEffect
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
        withTimeoutOrNull(SCROLL_RESTORE_TIMEOUT_MS) {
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
