package com.memrynote.app.app

import com.memrynote.app.app.scaffold.ScaffoldState
import com.memrynote.app.app.scaffold.ScaffoldStore
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

class ScaffoldStoreTest {
    @Test
    fun startsInLoadingAndPublishesReadyOnLoad() = runTest {
        var reads = 0
        val store =
            ScaffoldStore(
                readVersion = {
                    reads += 1
                    "0.1.$reads"
                },
                dispatcher = StandardTestDispatcher(testScheduler)
            )

        assertEquals(ScaffoldState.Loading, store.state.value)

        store.load()
        assertEquals(ScaffoldState.Ready("0.1.1"), store.state.value)

        store.load()
        assertEquals(ScaffoldState.Ready("0.1.2"), store.state.value)
        assertEquals(2, reads)
    }

    @Test
    fun publishesFailedWhenReaderThrowsUnsatisfiedLinkError() = runTest {
        val store =
            ScaffoldStore(
                readVersion = { throw UnsatisfiedLinkError("missing native lib") },
                dispatcher = StandardTestDispatcher(testScheduler)
            )

        store.load()
        assertEquals(ScaffoldState.Failed, store.state.value)
    }

    @Test
    fun publishesFailedWhenReaderThrowsException() = runTest {
        val store =
            ScaffoldStore(
                readVersion = { throw IllegalStateException("corrupt core") },
                dispatcher = StandardTestDispatcher(testScheduler)
            )

        store.load()
        assertEquals(ScaffoldState.Failed, store.state.value)
    }
}
