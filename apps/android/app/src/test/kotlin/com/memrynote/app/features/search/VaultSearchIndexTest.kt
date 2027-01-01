package com.memrynote.app.features.search

import com.memrynote.app.core.Log
import com.memrynote.app.features.notes.notesTestErrorMapping
import com.memrynote.app.features.sync.VaultSignals
import com.memrynote.core.BacklinkOrder
import com.memrynote.core.BacklinkRow
import com.memrynote.core.UnlinkedMention
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class VaultSearchIndexTest {
    private class Search(val pass: suspend () -> Unit) : VaultSearching {
        override suspend fun reindex() = pass()

        override suspend fun linksTo(targetId: String, order: BacklinkOrder) = emptyList<BacklinkRow>()

        override suspend fun unlinkedMentions(targetId: String) = emptyList<UnlinkedMention>()
    }

    @Test
    fun openWritePassAndBodyPullTriggerDebouncedReads() = runTest {
        val signals = VaultSignals()
        val first = MutableStateFlow(0)
        var calls = 0
        val index = VaultSearchIndex(Search { calls++ }, backgroundScope, notesTestErrorMapping())
        index.start(signals.indexRequested, first)
        advanceTimeBy(301)
        assertEquals(1, calls)
        repeat(5) {
            signals.emitIndexRequested()
            advanceTimeBy(100)
        }
        advanceTimeBy(199)
        assertEquals(1, calls)
        advanceTimeBy(2)
        assertEquals(2, calls)
        signals.emitBodyLanded()
        advanceTimeBy(301)
        first.value++
        advanceTimeBy(301)
        assertEquals(4, index.completed.value)
    }

    @Test
    fun callersWaitForOneFollowUpAndReadersObserveOnlyTheSettledPass() = runTest {
        val starts = List(2) { CompletableDeferred<Unit>() }
        var calls = 0
        val index = VaultSearchIndex(Search { starts[calls++].await() }, backgroundScope, notesTestErrorMapping())
        val first = launch { index.reindex() }
        runCurrent()
        repeat(5) { index.schedule() }
        val next = launch { index.reindex() }
        runCurrent()
        assertEquals(1, calls)
        starts.first().complete(Unit)
        runCurrent()
        assertEquals(2, calls)
        assertEquals(0, index.completed.value)
        assertFalse(first.isCompleted)
        assertFalse(next.isCompleted)
        starts.last().complete(Unit)
        next.join()
        first.join()
        assertEquals(1, index.completed.value)
    }

    @Test
    fun failedPassDoesNotPublishAndRetryClearsFailure() = runTest {
        var fail = true
        val index = VaultSearchIndex(
            Search { check(!fail) },
            backgroundScope,
            notesTestErrorMapping(),
            Log.capturing { _, _ -> }
        )
        index.reindex()
        assertNotNull(index.failure.value)
        assertEquals(0, index.completed.value)
        fail = false
        index.reindex()
        assertNull(index.failure.value)
        assertEquals(1, index.completed.value)
    }

    @Test
    fun onlyTheVaultIndexDrivesSearchBatches() {
        val features = File("src/main/kotlin/com/memrynote/app/features")
        check(features.isDirectory)
        val calls = Regex("""\.\s*reindex(?:Step)?\s*\(""")
        val offenders = features.walkTopDown()
            .filter { it.extension == "kt" && it.name != "VaultSearchIndex.kt" }
            .filter { calls.containsMatchIn(it.readText()) }
            .toList()
        assertEquals(emptyList<File>(), offenders)
    }
}
