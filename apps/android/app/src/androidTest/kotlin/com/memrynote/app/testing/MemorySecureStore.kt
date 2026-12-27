package com.memrynote.app.testing

import com.memrynote.core.SecureStore
import com.memrynote.core.SecureStoreKey

class MemorySecureStore : SecureStore {
    private val entries = HashMap<SecureStoreKey, ByteArray>()

    override fun get(key: SecureStoreKey): ByteArray? = synchronized(entries) {
        entries[key]?.copyOf()
    }

    override fun set(key: SecureStoreKey, value: ByteArray) {
        synchronized(entries) {
            entries[key] = value.copyOf()
        }
    }

    override fun delete(key: SecureStoreKey) {
        synchronized(entries) {
            entries.remove(key)
        }
    }

    override fun clear() {
        synchronized(entries) {
            entries.clear()
        }
    }

    companion object {
        private const val SIGNING_KEY_LENGTH = 64
        private const val KEY_STEP = 37
        private const val KEY_OFFSET = 11

        fun withDeviceSigningKey(): MemorySecureStore = MemorySecureStore().apply {
            set(
                SecureStoreKey.DEVICE_SIGNING_KEY,
                ByteArray(SIGNING_KEY_LENGTH) { (it * KEY_STEP + KEY_OFFSET).toByte() }
            )
        }
    }
}
