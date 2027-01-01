package com.memrynote.app.features.search

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.core.BacklinkOrder
import com.memrynote.core.BacklinkRow
import com.memrynote.core.Search
import com.memrynote.core.UnlinkedMention
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch

interface VaultSearching {
    suspend fun reindex()

    suspend fun linksTo(targetId: String, order: BacklinkOrder): List<BacklinkRow>

    suspend fun unlinkedMentions(targetId: String): List<UnlinkedMention>
}

class CoreVaultSearch(private val search: Search, private val executor: CoreExecutor) : VaultSearching {
    override suspend fun reindex() {
        // Yield the serial executor to note reads between core batches.
        do {
            val done = executor.run { search.reindexStep() != null }
        } while (!done)
    }

    override suspend fun linksTo(targetId: String, order: BacklinkOrder) = executor.run {
        search.linksTo(targetId, order)
    }

    override suspend fun unlinkedMentions(targetId: String) = executor.run { search.unlinkedMentions(targetId) }
}

class VaultSearchIndex(
    val search: VaultSearching,
    private val scope: CoroutineScope,
    private val mapping: ErrorMapping,
    private val log: Log = Log.storage
) {
    private val _completed = MutableStateFlow(0)
    val completed: StateFlow<Int> = _completed.asStateFlow()
    private val _failure = MutableStateFlow<UserFacingError?>(null)
    val failure: StateFlow<UserFacingError?> = _failure.asStateFlow()
    private var scheduled: Job? = null
    private var running: Job? = null
    private var again = false

    fun start(requests: Flow<Unit>, firstSyncLanded: StateFlow<Int>) {
        scope.launch { requests.collect { schedule() } }
        scope.launch { firstSyncLanded.drop(1).collect { schedule() } }
        schedule()
    }

    fun schedule() {
        if (running != null) {
            again = true
            return
        }
        scheduled?.cancel()
        scheduled = scope.launch {
            delay(DEBOUNCE_MS)
            scheduled = null
            reindex()
        }
    }

    suspend fun reindex() {
        scheduled?.cancel()
        scheduled = null
        val current = running
        if (current != null) {
            again = true
            current.join()
        } else {
            val job = scope.launch(start = CoroutineStart.LAZY) { drain() }
            running = job
            job.join()
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun drain() {
        try {
            do {
                again = false
                try {
                    search.reindex()
                    _failure.value = null
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    val mapped = mapping.userFacing(error)
                    log.error("the search index could not be brought up to date", LogDetail.Code(mapped.code))
                    _failure.value = mapped
                }
                currentCoroutineContext().ensureActive()
            } while (again)
            if (_failure.value == null) _completed.value += 1
        } finally {
            running = null
        }
    }

    private companion object {
        const val DEBOUNCE_MS = 300L
    }
}
