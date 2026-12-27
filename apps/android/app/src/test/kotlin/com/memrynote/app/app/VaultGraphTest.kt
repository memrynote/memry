package com.memrynote.app.app

import android.app.Application
import android.content.Context
import com.memrynote.app.testing.MainDispatcherRule
import com.memrynote.core.NoHandle
import com.memrynote.core.Vault
import com.memrynote.core.VaultSummary
import java.io.File
import kotlinx.coroutines.isActive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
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
    fun closeCancelsScopeClosesScreenStoresAndVaultHandle() {
        val appGraph = AppGraph(FakeApplication())
        val summary = VaultSummary(id = "vault-1", name = "Personal")
        val vault = Vault(NoHandle)
        val vaultGraph = appGraph.openVaultGraph(summary, vault, File("/tmp/memry-test-vault"))
        val heldStore = vaultGraph.screenStores.get(Any(), "note:1") { TrackedStore() }
        var shellClosed = 0
        vaultGraph.shell.onClose { shellClosed += 1 }

        assertSame(vaultGraph, appGraph.openVault.value)
        assertEquals("vault-1", vaultGraph.vaultId)
        assertEquals(summary, vaultGraph.summary)
        assertTrue(vaultGraph.scope.isActive)
        assertFalse(vault.uniffiIsDestroyed)

        appGraph.closeVaultGraph()

        assertNull(appGraph.openVault.value)
        assertFalse(vaultGraph.scope.isActive)
        assertTrue(vault.uniffiIsDestroyed)
        assertEquals(1, heldStore.closeCount)
        assertEquals(1, shellClosed)

        vaultGraph.close()
        assertEquals(1, heldStore.closeCount)
    }

    @Test
    fun openingSecondVaultClosesPreviousGraphFirst() {
        val appGraph = AppGraph(FakeApplication())
        val firstVault = Vault(NoHandle)
        val secondVault = Vault(NoHandle)

        val firstGraph =
            appGraph.openVaultGraph(
                VaultSummary(id = "vault-1", name = "First"),
                firstVault,
                File("/tmp/memry-test-vault-1")
            )
        val secondGraph =
            appGraph.openVaultGraph(
                VaultSummary(id = "vault-2", name = "Second"),
                secondVault,
                File("/tmp/memry-test-vault-2")
            )

        assertFalse(firstGraph.scope.isActive)
        assertTrue(firstVault.uniffiIsDestroyed)
        assertTrue(secondGraph.scope.isActive)
        assertFalse(secondVault.uniffiIsDestroyed)
        assertSame(secondGraph, appGraph.openVault.value)

        appGraph.closeVaultGraph()
        assertTrue(secondVault.uniffiIsDestroyed)
    }
}
