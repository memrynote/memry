package com.memrynote.app.features.unlock

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.core.RecoveryException
import com.memrynote.core.SecureStore
import com.memrynote.core.SecureStoreKey
import java.util.Locale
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

@Suppress("LongParameterList")
class RecoveryPhraseStore(
    private val executor: CoreExecutor,
    private val source: AccountKeyMaterialSource,
    private val secureStore: SecureStore,
    private val keyConfirmation: AccountKeyConfirmationStore,
    private val mapping: ErrorMapping,
    private val scope: CoroutineScope,
    private val accountEmail: () -> String? = { null },
    private val crypto: RecoveryCrypto = CoreRecoveryCrypto,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val log: Log = Log.auth,
    val reset: CloudResetStore? = null,
    private val onRecoveryFailure: suspend () -> Unit = {}
) {
    /**
     * Held raw in store memory only (never in `rememberSaveable`, `SavedStateHandle`,
     * or `DevicePrefs`) and cleared only on a successful unlock.
     */
    var phrase by mutableStateOf("")

    private val _isWorking = MutableStateFlow(false)
    val isWorking: StateFlow<Boolean> = _isWorking.asStateFlow()

    private val _isUnlocked = MutableStateFlow(false)
    val isUnlocked: StateFlow<Boolean> = _isUnlocked.asStateFlow()

    private val _error = MutableStateFlow<UserFacingError?>(null)
    val error: StateFlow<UserFacingError?> = _error.asStateFlow()

    private val _highlightedWord = MutableStateFlow<Int?>(null)
    val highlightedWord: StateFlow<Int?> = _highlightedWord.asStateFlow()

    private var unlockJob: Job? = null

    val typedWords: List<String>
        get() =
            phrase
                .split(WHITESPACE)
                .filter(String::isNotEmpty)
                .map { it.lowercase(Locale.ROOT) }

    val typedWordCount: Int
        get() = typedWords.size

    val canSubmit: Boolean
        get() = !_isWorking.value && typedWords.isNotEmpty()

    fun visibleErrorCode(): String? {
        val current = _error.value ?: return null
        return if (current.code == mapping.unrecognised.code) current.code.text else null
    }

    fun submitUnlock(): Job {
        val current = unlockJob
        if (current != null && current.isActive) return current
        val launched = scope.launch { unlock() }
        unlockJob = launched
        return launched
    }

    fun close() {
        unlockJob?.cancel()
        unlockJob = null
    }

    /**
     * Validate, fetch, derive, verify, and only then store so a wrong phrase
     * never writes to the secure store.
     */
    @Suppress("TooGenericExceptionCaught")
    suspend fun unlock() {
        if (_isWorking.value) return
        _isWorking.value = true
        _error.value = null
        _highlightedWord.value = null
        var masterKey: ByteArray? = null
        try {
            val typed = phrase
            val canonical = executor.run { crypto.validate(typed) }
            val material = source.accountKeyMaterial()
            val derived = executor.run { crypto.derive(canonical, material.kdfSalt) }
            masterKey = derived
            val matches =
                executor.run {
                    val local = crypto.verifier(derived)
                    crypto.matches(local, material.keyVerifier)
                }
            val current = if (matches && material.pendingResetId == null) source.accountKeyMaterial() else material
            if (!matches || current.keyVerifier != material.keyVerifier) {
                throw RecoveryException.VerifierMismatch()
            }
            if (current.pendingResetId != null) {
                source.recoverPendingReset(derived, current.pendingResetId)
            } else {
                withContext(ioDispatcher) { secureStore.set(SecureStoreKey.MASTER_KEY, derived) }
            }
            keyConfirmation.markConfirmed(
                keyVerifier = material.keyVerifier,
                accountEmail = accountEmail()
            )
            phrase = ""
            _isUnlocked.value = true
            log.notice("vault unlocked by recovery phrase")
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (t: Throwable) {
            record(t)
            onRecoveryFailure()
        } finally {
            masterKey?.fill(0)
            _isWorking.value = false
        }
    }

    private fun record(raised: Throwable) {
        if (raised is RecoveryException.UnknownWord) {
            // The offending word is used only to compute an index and dropped.
            val needle = raised.word.lowercase(Locale.ROOT)
            val index = typedWords.indexOf(needle)
            _highlightedWord.value = if (index >= 0) index else null
        }
        val mapped = mapping.userFacing(raised)
        log.error("unlock by recovery phrase failed", LogDetail.Code(mapped.code))
        _error.value = if (mapped.isUserVisible) mapped else null
    }

    companion object {
        const val EXPECTED_WORD_COUNT = 24
        private val WHITESPACE = Regex("\\s+")
    }
}
