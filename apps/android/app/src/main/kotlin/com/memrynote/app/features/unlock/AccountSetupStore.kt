package com.memrynote.app.features.unlock

import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.snapshots.SnapshotStateMap
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.core.ApiException
import com.memrynote.core.AuthException
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.EncryptionKeyState
import com.memrynote.core.SecureStore
import com.memrynote.core.SecureStoreKey
import java.util.Base64
import java.util.Locale
import kotlin.random.Random
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

interface AccountSetting {
    suspend fun keyMaterialIfConfigured(): AccountKeyMaterial?

    suspend fun completeSetup(kdfSaltBase64: String, keyVerifier: String)
}

class CoreAccountSetting(private val session: AuthSessionInterface, private val executor: CoreExecutor) :
    AccountSetting {
    override suspend fun keyMaterialIfConfigured(): AccountKeyMaterial? {
        val material = executor.await { session.keyMaterialIfConfigured() }
        return if (material == null || material.encryptionKeyState == EncryptionKeyState.UNCONFIGURED) {
            null
        } else {
            AccountKeyMaterial(
                kdfSalt = decodeKdfSalt(material.kdfSalt),
                keyVerifier = material.keyVerifier
            )
        }
    }

    override suspend fun completeSetup(kdfSaltBase64: String, keyVerifier: String) {
        executor.await {
            session.completeAccountSetup(kdfSaltBase64 = kdfSaltBase64, keyVerifier = keyVerifier)
        }
    }
}

sealed interface SetupPhase {
    data object Checking : SetupPhase

    data object Intro : SetupPhase

    data class Phrase(val words: List<String>) : SetupPhase

    data class Confirming(val words: List<String>) : SetupPhase

    data object Establishing : SetupPhase

    data object Established : SetupPhase

    data object AlreadyConfigured : SetupPhase

    data class Failed(val error: UserFacingError) : SetupPhase
}

@Suppress("LongParameterList", "TooManyFunctions")
class AccountSetupStore(
    private val account: AccountSetting,
    private val secureStore: SecureStore,
    private val keyConfirmation: AccountKeyConfirmationStore,
    private val executor: CoreExecutor,
    private val mapping: ErrorMapping,
    private val scope: CoroutineScope,
    val planName: String? = null,
    private val accountEmail: () -> String? = { null },
    private val crypto: RecoveryCrypto = CoreRecoveryCrypto,
    private val random: () -> Int = { Random.nextInt(RANDOM_BOUND) },
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val authLog: Log = Log.auth,
    private val secureStoreLog: Log = Log.secureStore
) {
    private val _phase = MutableStateFlow<SetupPhase>(SetupPhase.Checking)
    val phase: StateFlow<SetupPhase> = _phase.asStateFlow()

    private val _confirmationIndices = MutableStateFlow<List<Int>>(emptyList())
    val confirmationIndices: StateFlow<List<Int>> = _confirmationIndices.asStateFlow()

    val answers: SnapshotStateMap<Int, String> = mutableStateMapOf()

    private var phraseText: String? = null
    private var activeJob: Job? = null
    private var isChecking: Boolean = false

    val canDismiss: Boolean
        get() =
            when (_phase.value) {
                SetupPhase.Intro,
                is SetupPhase.Phrase,
                is SetupPhase.Confirming,
                is SetupPhase.Failed -> true

                SetupPhase.Checking,
                SetupPhase.Establishing,
                SetupPhase.Established,
                SetupPhase.AlreadyConfigured -> false
            }

    val currentWords: List<String>?
        get() =
            when (val current = _phase.value) {
                is SetupPhase.Phrase -> current.words

                is SetupPhase.Confirming -> current.words

                SetupPhase.Checking,
                SetupPhase.Intro,
                SetupPhase.Establishing,
                SetupPhase.Established,
                SetupPhase.AlreadyConfigured,
                is SetupPhase.Failed -> null
            }

    val canFinishConfirmation: Boolean
        get() {
            val indices = _confirmationIndices.value
            return indices.isNotEmpty() && indices.all { index -> isCorrect(answers[index].orEmpty(), index) }
        }

    fun start(): Job = launchIfIdle { begin() }

    fun requestCreateRecoveryKey(): Job = launchIfIdle { createRecoveryKey() }

    fun requestEstablish(): Job = launchIfIdle { establish() }

    fun requestStartOver(): Job = launchIfIdle { startOver() }

    fun close() {
        activeJob?.cancel()
        activeJob = null
    }

    private fun launchIfIdle(block: suspend () -> Unit): Job {
        val current = activeJob
        if (current != null && current.isActive) return current
        val launched = scope.launch { block() }
        activeJob = launched
        return launched
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun begin() {
        if (_phase.value !is SetupPhase.Checking || isChecking) return
        isChecking = true
        val nextPhase =
            try {
                val material = account.keyMaterialIfConfigured()
                if (material != null) {
                    authLog.notice("this account already holds key material")
                    clearStaleMasterKeyIfMismatch(material.keyVerifier)
                    SetupPhase.AlreadyConfigured
                } else {
                    SetupPhase.Intro
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (t: Throwable) {
                val mapped = mapping.userFacing(t)
                authLog.error("could not tell whether this account has keys", LogDetail.Code(mapped.code))
                SetupPhase.Failed(mapped)
            } finally {
                isChecking = false
            }
        _phase.value = nextPhase
    }

    suspend fun createRecoveryKey() {
        if (_phase.value !is SetupPhase.Intro) return
        val generated = executor.run { crypto.generatePhrase() }
        val words = generated.split(WHITESPACE).filter(String::isNotEmpty)
        phraseText = generated
        _confirmationIndices.value = confirmationIndices(words.size, random)
        answers.clear()
        authLog.notice("generated a recovery phrase for account setup")
        _phase.value = SetupPhase.Phrase(words)
    }

    fun continueToConfirmation() {
        val current = _phase.value as? SetupPhase.Phrase ?: return
        _phase.value = SetupPhase.Confirming(current.words)
    }

    fun showPhraseAgain() {
        val current = _phase.value as? SetupPhase.Confirming ?: return
        _phase.value = SetupPhase.Phrase(current.words)
    }

    fun updateAnswer(index: Int, value: String) {
        answers[index] = value
    }

    fun isCorrect(typed: String, index: Int): Boolean {
        val expected = currentWords?.getOrNull(index)
        val cleaned = typed.trim().lowercase(Locale.ROOT)
        return expected != null && cleaned.isNotEmpty() && cleaned == expected.lowercase(Locale.ROOT)
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun establish() {
        val current = _phase.value as? SetupPhase.Confirming ?: return
        val phrase = phraseText ?: current.words.joinToString(" ")
        _phase.value = SetupPhase.Establishing
        var masterKey: ByteArray? = null
        try {
            val salt = executor.run { crypto.generateSalt() }
            val derived = executor.run { crypto.derive(phrase, salt) }
            masterKey = derived
            val verifier = executor.run { crypto.verifier(derived) }
            val saltBase64 = Base64.getEncoder().encodeToString(salt)
            account.completeSetup(kdfSaltBase64 = saltBase64, keyVerifier = verifier)
            withContext(ioDispatcher) {
                secureStore.set(SecureStoreKey.MASTER_KEY, derived)
            }
            keyConfirmation.markConfirmed(keyVerifier = verifier, accountEmail = accountEmail())
            phraseText = null
            answers.clear()
            authLog.notice("first-device setup completed")
            _phase.value = SetupPhase.Established
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (t: Throwable) {
            if (isConflict(t)) {
                authLog.notice("account setup returned 409: keys already configured")
                clearStaleMasterKey()
                phraseText = null
                answers.clear()
                _phase.value = SetupPhase.AlreadyConfigured
            } else {
                val mapped = mapping.userFacing(t)
                authLog.error("first-device setup failed", LogDetail.Code(mapped.code))
                _phase.value = SetupPhase.Failed(mapped)
            }
        } finally {
            masterKey?.fill(0)
        }
    }

    suspend fun startOver() {
        phraseText = null
        _confirmationIndices.value = emptyList()
        answers.clear()
        _phase.value = SetupPhase.Checking
        begin()
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun clearStaleMasterKey() {
        withContext(ioDispatcher) {
            try {
                secureStore.delete(SecureStoreKey.MASTER_KEY)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (t: Throwable) {
                val mapped = mapping.userFacing(t)
                secureStoreLog.error("could not delete stale master key", LogDetail.Code(mapped.code))
            }
        }
        keyConfirmation.clear()
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun clearStaleMasterKeyIfMismatch(serverVerifier: String) {
        val localKey =
            withContext(ioDispatcher) {
                try {
                    secureStore.get(SecureStoreKey.MASTER_KEY)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (t: Throwable) {
                    val mapped = mapping.userFacing(t)
                    secureStoreLog.error(
                        "could not read local master key during setup check",
                        LogDetail.Code(mapped.code)
                    )
                    null
                }
            }
        if (localKey == null) {
            keyConfirmation.clear()
            return
        }
        val matches =
            try {
                executor.run {
                    val localVerifier =
                        try {
                            crypto.verifier(localKey)
                        } catch (_: Throwable) {
                            null
                        }
                    localVerifier != null && crypto.matches(localVerifier, serverVerifier)
                }
            } finally {
                localKey.fill(0)
            }
        if (!matches) {
            clearStaleMasterKey()
        }
    }

    companion object {
        private const val RANDOM_BOUND = 1_000_000
        private const val MIN_SPREAD_WORDS = 6
        private const val CONFIRMATION_COUNT = 3
        private const val HTTP_CONFLICT: UShort = 409u
        private val WHITESPACE = Regex("\\s+")

        fun confirmationIndices(wordCount: Int, random: () -> Int = { Random.nextInt(RANDOM_BOUND) }): List<Int> {
            if (wordCount < MIN_SPREAD_WORDS) {
                return (0 until minOf(wordCount, CONFIRMATION_COUNT)).toList()
            }
            val third = wordCount / CONFIRMATION_COUNT
            val remainder = wordCount - 2 * third
            return listOf(
                Math.floorMod(random(), third),
                third + Math.floorMod(random(), third),
                2 * third + Math.floorMod(random(), remainder)
            )
        }

        private fun isConflict(error: Throwable): Boolean {
            val apiStatus =
                when (error) {
                    is ApiException.Status -> error
                    is AuthException.Api -> error.source as? ApiException.Status
                    else -> null
                }
            return apiStatus?.status == HTTP_CONFLICT
        }
    }
}
