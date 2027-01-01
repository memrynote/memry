package com.memrynote.app.device.tasks

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.TasksSync
import com.memrynote.app.features.tasks.store.TasksViewState
import com.memrynote.app.features.tasks.store.TasksViewStateStorage
import com.memrynote.app.testing.ScratchVault
import com.memrynote.core.Tasks
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.test.runTest
import org.junit.Rule

abstract class TasksStoreFixture {
    @get:Rule
    val scratch = ScratchVault()

    protected class FakeSync : TasksSync {
        val passesFlow = MutableStateFlow(0)
        override val passes: StateFlow<Int> = passesFlow
        override val isSyncing: StateFlow<Boolean> = MutableStateFlow(false)
        override val failures: SharedFlow<UserFacingError> = MutableSharedFlow()
        var requestCount = 0
        var syncNowCount = 0

        override fun request() {
            requestCount += 1
        }

        override suspend fun syncNow() {
            syncNowCount += 1
        }
    }

    protected class MemoryStorage : TasksViewStateStorage {
        private val map = HashMap<String, TasksViewState>()

        override suspend fun read(vaultId: String): TasksViewState? = map[vaultId]

        override suspend fun write(vaultId: String, state: TasksViewState) {
            map[vaultId] = state
        }
    }

    protected fun testMapping(): ErrorMapping = ErrorMapping(
        strings = ErrorStrings { id, _ -> "res:$id" },
        log = Log.capturing { _, _ -> }
    )

    protected fun withStore(
        initialNow: ZonedDateTime = ZonedDateTime.of(2026, 1, 14, 12, 0, 0, 0, ZoneId.of("UTC")),
        block: suspend (TasksStore, Tasks, FakeSync, MemoryStorage, (ZonedDateTime) -> Unit) -> Unit
    ) = runTest {
        val core = scratch.vault.tasks(scratch.secureStore)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val sync = FakeSync()
        val storage = MemoryStorage()
        var currentNow = initialNow
        val store =
            TasksStore(
                core = core,
                executor = CoreExecutor(),
                sync = sync,
                storage = storage,
                vaultId = ScratchVault.VAULT_ID,
                scope = scope,
                mapping = ::testMapping,
                clock = { currentNow }
            )
        try {
            store.load()
            block(store, core, sync, storage) { nextNow -> currentNow = nextNow }
        } finally {
            scope.cancel()
            core.close()
        }
    }
}
