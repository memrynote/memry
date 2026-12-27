package com.memrynote.app.app.shell

import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isAltPressed
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.type

data class ShellKeyCommandHost(
    val layout: VaultTabLayout,
    val isModalPresenting: Boolean,
    val isShown: (VaultTab) -> Boolean,
    val selectTab: (VaultTab) -> Unit,
    val openSearch: (() -> Unit)?,
    val openQuickCapture: (() -> Unit)?,
    val newNote: (() -> Unit)?,
    val newTask: (() -> Unit)?,
    val openTodayJournal: (() -> Unit)?
)

object ShellKeyCommands {
    private val DIGIT_KEYS: List<Key> =
        listOf(
            Key.One,
            Key.Two,
            Key.Three,
            Key.Four,
            Key.Five,
            Key.Six,
            Key.Seven,
            Key.Eight,
            Key.Nine
        )

    fun handle(event: KeyEvent, host: ShellKeyCommandHost): Boolean {
        val eligible =
            event.type == KeyEventType.KeyDown &&
                !host.isModalPresenting &&
                (event.isCtrlPressed || event.isMetaPressed)
        return eligible &&
            dispatch(
                key = event.key,
                shift = event.isShiftPressed,
                alt = event.isAltPressed,
                host = host
            )
    }

    internal fun dispatch(key: Key, shift: Boolean, alt: Boolean, host: ShellKeyCommandHost): Boolean = when {
        host.isModalPresenting -> false
        shift && !alt -> key == Key.N && invokeIfPresent(host.openQuickCapture)
        !shift && alt -> key == Key.N && host.isShown(VaultTab.TASKS) && invokeIfPresent(host.newTask)
        !shift && !alt -> dispatchPrimary(key, host)
        else -> false
    }

    private fun dispatchPrimary(key: Key, host: ShellKeyCommandHost): Boolean = when (key) {
        Key.K -> invokeIfPresent(host.openSearch)

        Key.Comma -> {
            host.selectTab(VaultTab.MORE)
            true
        }

        Key.N -> invokeIfPresent(host.newNote)

        Key.T -> host.isShown(VaultTab.JOURNAL) && invokeIfPresent(host.openTodayJournal)

        else -> dispatchDigit(key, host)
    }

    private fun dispatchDigit(key: Key, host: ShellKeyCommandHost): Boolean {
        val page = DIGIT_KEYS.indexOf(key).takeIf { it >= 0 }?.let { host.layout.commandPages.getOrNull(it) }
        return if (page != null) {
            host.selectTab(page)
            true
        } else {
            false
        }
    }

    private fun invokeIfPresent(action: (() -> Unit)?): Boolean {
        if (action == null) return false
        action()
        return true
    }
}
