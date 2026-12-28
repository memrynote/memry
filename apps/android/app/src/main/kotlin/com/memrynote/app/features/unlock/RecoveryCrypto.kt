package com.memrynote.app.features.unlock

import com.memrynote.core.accountKeyVerifier
import com.memrynote.core.accountKeyVerifierMatches
import com.memrynote.core.deriveMasterKey
import com.memrynote.core.generateKdfSalt
import com.memrynote.core.generateRecoveryPhrase
import com.memrynote.core.validateRecoveryPhrase

interface RecoveryCrypto {
    fun validate(phrase: String): String

    fun derive(phrase: String, salt: ByteArray): ByteArray

    fun verifier(masterKey: ByteArray): String

    fun matches(local: String, server: String): Boolean

    fun generatePhrase(): String

    fun generateSalt(): ByteArray
}

object CoreRecoveryCrypto : RecoveryCrypto {
    override fun validate(phrase: String): String = validateRecoveryPhrase(phrase)

    override fun derive(phrase: String, salt: ByteArray): ByteArray = deriveMasterKey(phrase, salt)

    override fun verifier(masterKey: ByteArray): String = accountKeyVerifier(masterKey)

    override fun matches(local: String, server: String): Boolean = accountKeyVerifierMatches(local, server)

    override fun generatePhrase(): String = generateRecoveryPhrase()

    override fun generateSalt(): ByteArray = generateKdfSalt()
}
