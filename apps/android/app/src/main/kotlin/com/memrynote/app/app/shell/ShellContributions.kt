package com.memrynote.app.app.shell

import androidx.compose.runtime.Composable
import androidx.navigation3.runtime.EntryProviderScope
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.runtime.entryProvider
import com.memrynote.app.app.links.CaptureKindName

class ShellContributions {
    private val roots = LinkedHashMap<VaultTab, @Composable () -> Unit>()
    private val initialStacks = LinkedHashMap<VaultTab, () -> List<ShellRoute>>()
    private val entryBlocks = ArrayList<EntryProviderScope<ShellRoute>.(ShellNavigator) -> Unit>()
    private val closeActions = ArrayList<() -> Unit>()

    var search: (() -> ShellRoute)? = null
    var quickCapture: ((CaptureKindName?) -> Unit)? = null
    var newNote: (() -> Unit)? = null
    var newTask: (() -> Unit)? = null
    var onCalendarLink: ((date: String?, event: String?) -> Unit)? = null

    fun root(tab: VaultTab, content: @Composable () -> Unit) {
        require(tab != VaultTab.HOME) { "HOME is hidden and must not be registered" }
        roots[tab] = content
    }

    fun initialStack(tab: VaultTab, stack: () -> List<ShellRoute>) {
        require(tab != VaultTab.HOME) { "HOME is hidden and must not be registered" }
        initialStacks[tab] = stack
    }

    fun entries(block: EntryProviderScope<ShellRoute>.(ShellNavigator) -> Unit) {
        entryBlocks.add(block)
    }

    fun onClose(action: () -> Unit) {
        closeActions.add(action)
    }

    fun rootContent(tab: VaultTab): (@Composable () -> Unit)? = roots[tab]

    fun initialStackFor(tab: VaultTab): List<ShellRoute> =
        initialStacks[tab]?.invoke()?.takeIf { it.isNotEmpty() } ?: listOf(PageRoot(tab))

    fun buildEntryProvider(
        navigator: ShellNavigator,
        fallbackRoot: @Composable (VaultTab) -> Unit
    ): (ShellRoute) -> NavEntry<ShellRoute> = entryProvider {
        entry<PageRoot> { key ->
            val registered = roots[key.tab]
            if (registered != null) {
                registered()
            } else {
                fallbackRoot(key.tab)
            }
        }
        for (block in entryBlocks) {
            block(navigator)
        }
    }

    fun runCloseActions() {
        var failure: Exception? = null
        for (action in closeActions) {
            try {
                action()
            } catch (
                @Suppress("TooGenericExceptionCaught")
                error: Exception
            ) {
                val first = failure
                if (first == null) {
                    failure = error
                } else if (first !== error) {
                    first.addSuppressed(error)
                }
            }
        }
        failure?.let { throw it }
    }
}
