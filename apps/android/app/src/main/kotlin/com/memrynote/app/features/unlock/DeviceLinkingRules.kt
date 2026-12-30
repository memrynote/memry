package com.memrynote.app.features.unlock

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.core.ApiException
import com.memrynote.core.LinkingException
import com.memrynote.core.RecoveryException
import com.memrynote.core.SecureStore
import com.memrynote.core.SecureStoreKey
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.withContext

enum class LinkPhase {
    IDLE,
    SCANNING,
    SUBMITTING,
    CONFIRMING,
    EXPIRED,
    FAILED,
    LINKED,
    ALREADY_LINKED
}

internal sealed interface PollFailureDecision {
    data class RetryAfter(val waitMs: Long) : PollFailureDecision

    data class End(val phase: LinkPhase) : PollFailureDecision
}

internal object DeviceLinkingRules {
    const val POLL_INTERVAL_MS = 3_000L
    const val ANSWER_TIMEOUT_MS = 15_000L
    private const val SECONDS_PER_MINUTE = 60L

    fun phaseAfterScanFailure(raised: LinkingException): LinkPhase = when (raised) {
        is LinkingException.InvalidQrPayload,
        is LinkingException.InvalidBase64,
        is LinkingException.InvalidLength -> LinkPhase.IDLE

        is LinkingException.SessionExpired -> LinkPhase.EXPIRED

        is LinkingException.Api ->
            if (isServerSessionExpired(raised.source)) LinkPhase.EXPIRED else LinkPhase.FAILED

        is LinkingException.ScanMacInvalid,
        is LinkingException.ConfirmMacInvalid,
        is LinkingException.InvalidVaultTransfer,
        is LinkingException.NotScanned,
        is LinkingException.AlreadyScanned,
        is LinkingException.PollBudgetExhausted,
        is LinkingException.Crypto,
        is LinkingException.Cbor,
        is LinkingException.SecureStore -> LinkPhase.FAILED
    }

    fun pollFailureDecision(raised: LinkingException): PollFailureDecision = when (raised) {
        is LinkingException.PollBudgetExhausted -> PollFailureDecision.RetryAfter(raised.retryInMs.toLong())

        is LinkingException.Api ->
            when {
                raised.source is ApiException.RateLimited ||
                    raised.source is ApiException.Transport -> PollFailureDecision.RetryAfter(POLL_INTERVAL_MS)

                isServerSessionExpired(raised.source) -> PollFailureDecision.End(LinkPhase.EXPIRED)

                else -> PollFailureDecision.End(LinkPhase.FAILED)
            }

        is LinkingException.SessionExpired -> PollFailureDecision.End(LinkPhase.EXPIRED)

        is LinkingException.InvalidQrPayload,
        is LinkingException.InvalidLength,
        is LinkingException.InvalidBase64,
        is LinkingException.ScanMacInvalid,
        is LinkingException.ConfirmMacInvalid,
        is LinkingException.InvalidVaultTransfer,
        is LinkingException.NotScanned,
        is LinkingException.AlreadyScanned,
        is LinkingException.Crypto,
        is LinkingException.Cbor,
        is LinkingException.SecureStore -> PollFailureDecision.End(LinkPhase.FAILED)
    }

    fun minutesRemaining(expiresAtEpochSeconds: Long?, now: Instant): Int? {
        val seconds = expiresAtEpochSeconds?.minus(now.epochSecond) ?: 0L
        return if (seconds <= 0L) {
            null
        } else {
            maxOf(1, ((seconds + SECONDS_PER_MINUTE - 1) / SECONDS_PER_MINUTE).toInt())
        }
    }

    private fun isServerSessionExpired(error: ApiException): Boolean =
        error is ApiException.Status && error.code == "LINKING_SESSION_EXPIRED"
}

@Suppress("LongParameterList")
internal class DeviceLinkingKeyHelper(
    private val secureStore: SecureStore,
    private val keyConfirmation: AccountKeyConfirmationStore,
    private val executor: CoreExecutor,
    private val mapping: ErrorMapping,
    private val accountEmail: () -> String?,
    private val crypto: RecoveryCrypto,
    private val ioDispatcher: CoroutineDispatcher,
    private val secureStoreLog: Log
) {
    @Suppress("TooGenericExceptionCaught")
    private suspend fun readMasterKey(logFailure: Boolean): ByteArray? = withContext(ioDispatcher) {
        try {
            secureStore.get(SecureStoreKey.MASTER_KEY)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (t: Throwable) {
            if (logFailure) {
                val mapped = mapping.userFacing(t)
                secureStoreLog.error("could not tell whether the master key is present", LogDetail.Code(mapped.code))
            }
            null
        }
    }

    suspend fun holdsConfirmedMasterKey(): Boolean {
        val key = readMasterKey(logFailure = true) ?: return false
        return try {
            executor.run { keyConfirmation.isConfirmed(key, accountEmail()) }
        } finally {
            key.fill(0)
        }
    }

    suspend fun confirmLinkedKey(account: CoreAccountKeyMaterial? = null) {
        val key = readMasterKey(logFailure = false)
        val verifier =
            key?.let { bytes ->
                try {
                    executor.run { runCatching { crypto.verifier(bytes) }.getOrNull() }
                } finally {
                    bytes.fill(0)
                }
            }
        if (account != null) {
            val material = account.accountKeyMaterial()
            if (verifier == null || !crypto.matches(verifier, material.keyVerifier)) {
                throw RecoveryException.VerifierMismatch()
            }
            material.pendingResetId?.let { account.cancelCloudReset(it) }
        }
        keyConfirmation.markConfirmed(keyVerifier = verifier, accountEmail = accountEmail())
    }
}
