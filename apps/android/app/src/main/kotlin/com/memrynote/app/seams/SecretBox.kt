package com.memrynote.app.seams

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.UserNotAuthenticatedException
import java.security.GeneralSecurityException
import java.security.InvalidKeyException
import java.security.KeyStore
import java.security.ProviderException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

interface SecretBox {
    fun seal(aad: ByteArray, plaintext: ByteArray): ByteArray

    fun open(aad: ByteArray, sealed: ByteArray): ByteArray

    fun destroy()
}

internal interface WrappingKeyStore {
    fun get(): SecretKey?

    fun getOrCreate(): SecretKey

    fun delete()

    fun invalidate(): Boolean = false
}

internal class AndroidWrappingKeyStore internal constructor(
    private val loadExisting: () -> SecretKey?,
    private val generateNew: () -> SecretKey,
    private val deleteEntry: () -> Unit
) : WrappingKeyStore {
    constructor(alias: String) : this(
        loadExisting = {
            val store = loadKeyStore()
            val entry = store.getEntry(alias, null) as? KeyStore.SecretKeyEntry
            entry?.secretKey
        },
        generateNew = {
            val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
            val spec =
                KeyGenParameterSpec.Builder(
                    alias,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
                )
                    .setKeySize(KEY_SIZE_BITS)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setRandomizedEncryptionRequired(true)
                    .build()
            generator.init(spec)
            generator.generateKey()
        },
        deleteEntry = {
            val store = loadKeyStore()
            if (store.containsAlias(alias)) {
                store.deleteEntry(alias)
            }
        }
    )

    private val lock = Any()

    // Caches only the opaque AndroidKeyStore TEE handle (encoded == null); never raw key bytes.
    @Volatile
    private var cachedKey: SecretKey? = null

    override fun get(): SecretKey? {
        cachedKey?.let { return it }
        return synchronized(lock) {
            cachedKey ?: loadExisting()?.also { cachedKey = it }
        }
    }

    override fun getOrCreate(): SecretKey {
        cachedKey?.let { return it }
        return synchronized(lock) {
            cachedKey ?: (loadExisting() ?: generateNew()).also { cachedKey = it }
        }
    }

    override fun delete() {
        synchronized(lock) {
            cachedKey = null
            deleteEntry()
        }
    }

    override fun invalidate(): Boolean = synchronized(lock) {
        val hadCached = cachedKey != null
        cachedKey = null
        hadCached
    }

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val KEY_SIZE_BITS = 256

        private fun loadKeyStore(): KeyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
    }
}

class KeystoreSecretBox internal constructor(private val keys: WrappingKeyStore) : SecretBox {
    constructor(alias: String = DEFAULT_ALIAS) : this(AndroidWrappingKeyStore(alias))

    override fun seal(aad: ByteArray, plaintext: ByteArray): ByteArray = withKeyRetry {
        val key = keys.getOrCreate()
        val cipher = Cipher.getInstance(CIPHER_TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD(aad)
        val ciphertext = cipher.doFinal(plaintext)
        val iv = cipher.iv
        if (iv == null || iv.size != IV_LENGTH_BYTES) {
            throw GeneralSecurityException("unexpected GCM IV length")
        }
        val output = ByteArray(1 + IV_LENGTH_BYTES + ciphertext.size)
        output[0] = FORMAT_VERSION
        System.arraycopy(iv, 0, output, 1, IV_LENGTH_BYTES)
        System.arraycopy(ciphertext, 0, output, 1 + IV_LENGTH_BYTES, ciphertext.size)
        output
    }

    override fun open(aad: ByteArray, sealed: ByteArray): ByteArray {
        validateSealed(sealed)
        return withKeyRetry {
            val key = keys.get() ?: throw GeneralSecurityException("wrapping key missing")
            val cipher = Cipher.getInstance(CIPHER_TRANSFORMATION)
            val spec = GCMParameterSpec(TAG_LENGTH_BITS, sealed, 1, IV_LENGTH_BYTES)
            cipher.init(Cipher.DECRYPT_MODE, key, spec)
            cipher.updateAAD(aad)
            cipher.doFinal(sealed, 1 + IV_LENGTH_BYTES, sealed.size - 1 - IV_LENGTH_BYTES)
        }
    }

    private inline fun <T> withKeyRetry(block: () -> T): T = try {
        block()
    } catch (e: UserNotAuthenticatedException) {
        keys.invalidate()
        throw e
    } catch (e: InvalidKeyException) {
        if (!keys.invalidate()) throw e
        try {
            block()
        } catch (retryError: InvalidKeyException) {
            keys.invalidate()
            throw retryError
        } catch (retryError: ProviderException) {
            keys.invalidate()
            throw retryError
        }
    } catch (e: ProviderException) {
        keys.invalidate()
        throw e
    }

    private fun validateSealed(sealed: ByteArray) {
        if (sealed.size < MIN_SEALED_BYTES) {
            throw GeneralSecurityException("sealed secret shorter than minimum length")
        }
        if (sealed[0] != FORMAT_VERSION) {
            throw GeneralSecurityException("unsupported sealed secret version")
        }
    }

    override fun destroy() {
        keys.delete()
    }

    companion object {
        const val DEFAULT_ALIAS = "com.memry.sync.wrap.v1"
        const val FORMAT_VERSION: Byte = 0x01
        const val IV_LENGTH_BYTES = 12
        const val TAG_LENGTH_BYTES = 16
        const val MIN_SEALED_BYTES = 1 + IV_LENGTH_BYTES + TAG_LENGTH_BYTES
        private const val TAG_LENGTH_BITS = TAG_LENGTH_BYTES * 8
        private const val CIPHER_TRANSFORMATION = "AES/GCM/NoPadding"
    }
}
