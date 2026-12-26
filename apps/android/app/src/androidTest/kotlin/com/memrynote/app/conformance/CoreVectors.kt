package com.memrynote.app.conformance

import com.memrynote.app.testing.VectorMeta
import kotlinx.serialization.Serializable

@Serializable
data class Bip39UnlockVectors(val meta: VectorMeta, val bip39: List<PhraseCase>, val verifiers: List<VerifierCase>) {
    @Serializable
    data class PhraseCase(
        val name: String,
        val mnemonic: String,
        val wordCount: Int? = null,
        val canonicalised: String? = null,
        val expectedValid: Boolean? = null
    )

    @Serializable
    data class VerifierCase(
        val name: String,
        val mnemonic: String? = null,
        val kdfSaltHex: String? = null,
        val expectedMasterKeyHex: String? = null,
        val expectedVaultKeyHex: String? = null,
        val expectedAccountKeyVerifierB64: String? = null,
        val serverVerifierB64: String? = null,
        val expectedMatch: Boolean? = null,
        val masterKeyHex: String? = null,
        val expectedB64: String? = null,
        val vaultKeyHex: String? = null,
        val vaultId: String? = null,
        val ed25519PublicKeyHex: String? = null,
        val expectedDeviceIdHex: String? = null
    )
}

@Serializable
data class CompressionVectors(
    val meta: VectorMeta,
    val cases: List<FrameCase>,
    val readerCases: List<ReaderCase>,
    val errorCases: List<ErrorCase>
) {
    @Serializable
    data class FrameCase(
        val name: String,
        val inputHex: String,
        val inputBytes: Int,
        val expectedFlag: Int? = null,
        val expectedFrameHex: String,
        val expectedInflatedHex: String
    )

    @Serializable
    data class ReaderCase(val name: String, val frameHex: String, val expectedInflatedHex: String)

    @Serializable
    data class ErrorCase(val name: String, val frameHex: String)
}

@Serializable
data class CryptoVectors(
    val kdfDeriveFromKey: List<KdfRow>,
    val ed25519: Ed25519,
    val vaultUnlockFlow: VaultUnlockFlow
) {
    val reachableKdfRows: List<KdfRow>
        get() = kdfDeriveFromKey.filter { it.contextName in REACHABLE_CONTEXTS }

    @Serializable
    data class KdfRow(
        val contextName: String,
        val subkeyId: Int,
        val length: Int,
        val masterKeyHex: String,
        val derivedHex: String
    )

    @Serializable
    data class Ed25519(val publicKeyHex: String, val deviceIdHex: String)

    @Serializable
    data class VaultUnlockFlow(val masterKeyHex: String, val keyVerifierBase64: String, val vaultKeyHex: String)

    companion object {
        val REACHABLE_CONTEXTS = listOf("memry-vault-key-v1", "memry-key-verifier-v1")
    }
}

@Serializable
data class RecordEnvelopeVectors(val cases: List<EnvelopeCase>) {
    @Serializable
    data class EnvelopeCase(val name: String, val input: Input, val expected: Expected) {
        @Serializable
        data class Input(val contentUtf8: String)

        @Serializable
        data class Expected(val compressedHex: String)
    }
}
