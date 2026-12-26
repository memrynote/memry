package com.memrynote.app.app

import android.app.Application
import android.content.Context
import com.memrynote.app.testing.MainDispatcherRule
import java.io.File
import kotlinx.coroutines.isActive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class VaultGraphTest {
    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    private class FakeApplication : Application() {
        override fun getApplicationContext(): Context = this
    }

    private class TrackedStore : AutoCloseable {
        var closeCount: Int = 0
            private set

        override fun close() {
            closeCount += 1
        }
    }

    @Test
    fun closeCancelsScopeIsIdempotentAndClosesHeldScreenStores() {
        val appGraph = AppGraph(FakeApplication())
        val vaultGraph = appGraph.openVaultGraph("vault-1", File("/tmp/memry-test-vault"))
        val heldStore = vaultGraph.screenStores.get(Any(), "note:1") { TrackedStore() }

        assertTrue(vaultGraph.scope.isActive)

        vaultGraph.close()

        assertFalse(vaultGraph.scope.isActive)
        assertEquals(1, heldStore.closeCount)

        vaultGraph.close()

        assertFalse(vaultGraph.scope.isActive)
        assertEquals(1, heldStore.closeCount)
    }
}
