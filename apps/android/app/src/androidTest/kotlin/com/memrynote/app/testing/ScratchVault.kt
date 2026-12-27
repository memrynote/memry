package com.memrynote.app.testing

import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.core.Vault
import java.io.File
import java.util.UUID
import org.junit.rules.ExternalResource

class ScratchVault : ExternalResource() {
    lateinit var directory: File
    lateinit var vault: Vault
    val secureStore: MemorySecureStore = MemorySecureStore.withDeviceSigningKey()

    override fun before() {
        val cacheDir = InstrumentationRegistry.getInstrumentation().targetContext.cacheDir
        val dir = File(cacheDir, "test-vault-${UUID.randomUUID()}")
        if (!dir.mkdirs() && !dir.isDirectory) {
            throw AssertionError("failed to create scratch vault directory: ${dir.path}")
        }
        directory = dir
        vault = Vault.open(VAULT_ID, directory.path)
    }

    override fun after() {
        try {
            if (::vault.isInitialized) {
                vault.close()
            }
        } finally {
            if (::directory.isInitialized) {
                directory.deleteRecursively()
            }
        }
    }

    companion object {
        const val VAULT_ID = "vault-test"
    }
}
