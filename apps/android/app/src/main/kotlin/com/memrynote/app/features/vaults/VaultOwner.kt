package com.memrynote.app.features.vaults

import com.memrynote.app.app.AppGraph
import com.memrynote.app.app.VaultGraph
import com.memrynote.app.features.sync.VaultFillerMinting
import com.memrynote.app.features.sync.VaultFilling
import com.memrynote.core.VaultSummary
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.job
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

// Main-confined. An open may suspend; only opens of the same database must wait for it.
internal class VaultOwner {
    private val opening = mutableMapOf<String, Mutex>()
    private val foreground = MutableStateFlow<VaultGraph?>(null)
    val published = foreground.asStateFlow()
    private var held: VaultGraph? = null
    private var selections = 0
    private val workers = mutableSetOf<Job>()
    private val retiring = mutableSetOf<Job>()
    var generation = 0L
        private set

    fun publish(app: AppGraph, summary: VaultSummary, opened: OpenedVault, filler: VaultFilling?): VaultGraph {
        val existing = held
        val graph = if (existing != null && existing.vault === opened.vault) {
            if (existing.isHeadless) existing.startForeground()
            existing
        } else {
            if (existing != null) close()
            VaultGraph(app, summary, opened.vault, opened.directory, filler)
        }
        held = graph
        foreground.value = graph
        return graph
    }

    fun invalidate() {
        generation++
        val active = workers.toList()
        retiring.addAll(active)
        workers.clear()
        active.forEach { it.cancel() }
    }

    fun close() {
        val old = held
        held = null
        foreground.value = null
        invalidate()
        old?.let(::retire)
    }

    private fun retire(graph: VaultGraph) {
        retiring.add(graph.scope.coroutineContext.job)
        graph.close()
    }

    private fun releaseIfIdle() {
        val graph = held ?: return
        if (graph.isHeadless && workers.isEmpty() && opening[graph.vaultId]?.isLocked != true) {
            held = null
            retire(graph)
        }
    }

    private suspend fun awaitRelease() {
        retiring.removeAll { it.isCompleted }
        retiring.toList().joinAll()
    }

    suspend fun select(id: String, work: suspend () -> Unit) {
        selections++
        try {
            locked(id, work)
        } finally {
            selections--
        }
    }

    private suspend fun <T> locked(id: String, work: suspend () -> T): T {
        val mutex = opening.getOrPut(id) { Mutex() }
        try {
            return mutex.withLock {
                awaitRelease()
                work()
            }
        } finally {
            if (!mutex.isLocked) opening.remove(id, mutex)
            releaseIfIdle()
        }
    }

    suspend fun inspect(opener: VaultOpening, id: String, read: suspend (OpenedVault) -> Boolean): Boolean =
        locked(id) {
            val current = held
            if (current != null && current.vaultId == id) {
                read(OpenedVault(current.vault, current.directory))
            } else {
                val opened = opener.open(id)
                opened.vault.use { read(opened) }
            }
        }

    suspend fun acquire(
        opener: VaultOpening,
        summary: VaultSummary,
        mint: VaultFillerMinting?,
        accept: suspend (OpenedVault, VaultFilling?) -> Boolean
    ): Boolean {
        val existing = held
        if (existing != null && existing.matches(summary.id, mint)) {
            return accept(OpenedVault(existing.vault, existing.directory), existing.filler)
        }
        if (existing != null) {
            close()
            awaitRelease()
        }
        val opened = opener.open(summary.id)
        var filler: VaultFilling? = null
        var accepted = false
        try {
            currentCoroutineContext().ensureActive()
            filler = mint?.filler(opened.vault, summary.id, VaultLabel.of(summary).fallbackText)
            currentCoroutineContext().ensureActive()
            accepted = accept(opened, filler)
            return accepted
        } finally {
            if (!accepted) {
                filler?.close()
                opened.vault.close()
            }
        }
    }

    suspend fun background(
        app: AppGraph,
        opener: VaultOpening,
        target: BackgroundVault.Target,
        valid: suspend () -> Boolean,
        work: suspend (VaultGraph) -> Unit
    ): Boolean = coroutineScope {
        val (summary, _, mint) = target
        val job = currentCoroutineContext().job
        val graph = locked(summary.id) {
            if (!valid() || selections > 0) return@locked null
            val active = held
            if (active != null && !active.matches(summary.id, mint)) return@locked null
            if (active == null) {
                val accepted = acquire(opener, summary, mint) { opened, filler ->
                    if (!valid() || held != null) return@acquire false
                    held = VaultGraph(app, summary, opened.vault, opened.directory, filler, headless = true)
                    true
                }
                if (!accepted) return@locked null
            }
            held?.also { workers.add(job) }
        } ?: return@coroutineScope false
        try {
            work(graph)
            true
        } finally {
            workers.remove(job)
            releaseIfIdle()
        }
    }
}

private fun VaultGraph.matches(id: String, mint: VaultFillerMinting?) =
    vaultId == id && (filler != null) == (mint != null)
