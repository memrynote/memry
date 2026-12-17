package com.memrynote.app.app.scaffold

import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

class ScaffoldStoreTest {
    @Test
    fun publishesTheVersionFromTheVersionReader() =
        runTest {
            var reads = 0
            val store = ScaffoldStore({ (++reads).toString() }, StandardTestDispatcher(testScheduler))
            assertEquals(ScaffoldState.Loading, store.state.value)
            store.load()
            assertEquals(ScaffoldState.Ready("1"), store.state.value)
            store.load()
            assertEquals(ScaffoldState.Ready("2"), store.state.value)
        }

    @Test
    fun mapsNativeLoadFailureWithoutExposingItsMessage() =
        runTest {
            val store =
                ScaffoldStore(
                    { throw UnsatisfiedLinkError("native library load failed") },
                    StandardTestDispatcher(testScheduler),
                )
            store.load()
            assertEquals(ScaffoldState.Failed, store.state.value)
        }
}
