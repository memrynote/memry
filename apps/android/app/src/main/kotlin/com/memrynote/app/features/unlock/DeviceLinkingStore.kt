package com.memrynote.app.features.unlock

import androidx.camera.core.SurfaceRequest
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.seams.CameraInterruption
import com.memrynote.app.seams.QrScanner
import com.memrynote.core.CaptureException
import com.memrynote.core.CapturePermission
import com.memrynote.core.DeviceLinkInterface
import com.memrynote.core.LinkingException
import com.memrynote.core.LinkingPoll
import com.memrynote.core.SecureStore
import com.memrynote.core.VaultSummary
import java.time.Instant
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

@Suppress("LongParameterList", "TooManyFunctions")
class DeviceLinkingStore(
    private val link: DeviceLinkInterface,
    private val capture: QrScanner,
    secureStore: SecureStore,
    keyConfirmation: AccountKeyConfirmationStore,
    private val executor: CoreExecutor,
    private val mapping: ErrorMapping,
    private val scope: CoroutineScope,
    accountEmail: () -> String? = { null },
    crypto: RecoveryCrypto = CoreRecoveryCrypto,
    private val clock: () -> Instant = { Instant.now() },
    private val waitForAnswerTimeout: suspend () -> Unit = { delay(ANSWER_TIMEOUT_MS) },
    ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val authLog: Log = Log.auth,
    secureStoreLog: Log = Log.secureStore,
    private val reconcileFailure: suspend (Throwable) -> Boolean = { false },
    private val onRecoveryFailure: suspend () -> Unit = {}
) {
    private val _phase = MutableStateFlow(LinkPhase.IDLE)
    val phase: StateFlow<LinkPhase> = _phase.asStateFlow()

    private val _sasCode = MutableStateFlow<String?>(null)
    val sasCode: StateFlow<String?> = _sasCode.asStateFlow()
    private val _expiresAt = MutableStateFlow<Long?>(null)
    val expiresAt: StateFlow<Long?> = _expiresAt.asStateFlow()
    private val _vaults = MutableStateFlow<List<VaultSummary>>(emptyList())
    val vaults: StateFlow<List<VaultSummary>> = _vaults.asStateFlow()

    private val _error = MutableStateFlow<UserFacingError?>(null)
    val error: StateFlow<UserFacingError?> = _error.asStateFlow()

    private val _isLinked = MutableStateFlow(false)
    val isLinked: StateFlow<Boolean> = _isLinked.asStateFlow()

    private val _minutesRemaining = MutableStateFlow<Int?>(null)
    val minutesRemaining: StateFlow<Int?> = _minutesRemaining.asStateFlow()

    val surfaceRequest: StateFlow<SurfaceRequest?> = capture.surfaceRequest
    val interruption: StateFlow<CameraInterruption?> = capture.interruption

    // In memory only; never persist QR payloads across process death.
    var typedPayload by mutableStateOf("")

    private val keys =
        DeviceLinkingKeyHelper(
            secureStore = secureStore,
            keyConfirmation = keyConfirmation,
            executor = executor,
            mapping = mapping,
            accountEmail = accountEmail,
            crypto = crypto,
            ioDispatcher = ioDispatcher,
            secureStoreLog = secureStoreLog
        )

    private var pollJob: Job? = null
    private var scanJob: Job? = null
    private var submitJob: Job? = null
    private var beginJob: Job? = null
    private var submissionGeneration = 0
    private val closed = AtomicBoolean(false)

    val isWorking: Boolean
        get() = _phase.value == LinkPhase.SCANNING || _phase.value == LinkPhase.SUBMITTING

    val canSubmitTypedPayload: Boolean
        get() = !isWorking && typedPayload.isNotEmpty()

    fun visibleErrorCode(): String? {
        val current = _error.value ?: return null
        return if (current.code == mapping.unrecognised.code) current.code.text else null
    }

    fun start(): Job {
        val current = beginJob
        if (_phase.value != LinkPhase.IDLE || current?.isActive == true) return current ?: scope.launch {}
        return scope.launch { begin() }.also { beginJob = it }
    }

    fun startCameraScan(): Job = scope.launch { scanWithCamera() }

    fun startSubmitTypedPayload(): Job {
        val current = submitJob
        if (!canSubmitTypedPayload || current?.isActive == true) return current ?: scope.launch {}
        return scope.launch { submitTypedPayload() }.also { submitJob = it }
    }

    fun pasteAndSubmit(pasted: String): Job {
        typedPayload = pasted
        return startSubmitTypedPayload()
    }

    fun requestStop(): Job = scope.launch { stop() }

    fun requestStartOver(): Job = scope.launch { startOver() }

    suspend fun begin() {
        if (keys.holdsConfirmedMasterKey()) {
            setPhase(LinkPhase.ALREADY_LINKED)
            authLog.notice("device linking skipped: this device already holds the master key")
        }
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun scanWithCamera() {
        if (isWorking || _phase.value == LinkPhase.ALREADY_LINKED) return
        if (keys.holdsConfirmedMasterKey()) {
            setPhase(LinkPhase.ALREADY_LINKED)
            authLog.notice("device linking refused: this device already holds the master key")
            return
        }
        _error.value = null
        setPhase(LinkPhase.SCANNING)

        val currentJob =
            scope.launch {
                val payload =
                    try {
                        val permission = capture.requestPermission()
                        when (permission) {
                            CapturePermission.GRANTED -> capture.scan()

                            CapturePermission.RESTRICTED -> throw CaptureException.Restricted()

                            CapturePermission.DENIED,
                            CapturePermission.NOT_ASKED -> throw CaptureException.NotPermitted()
                        }
                    } catch (_: CancellationException) {
                        if (_phase.value == LinkPhase.SCANNING) {
                            setPhase(LinkPhase.IDLE)
                        }
                        return@launch
                    } catch (t: Throwable) {
                        record(t, LinkPhase.IDLE)
                        return@launch
                    }
                submit(payload)
            }
        scanJob = currentJob
        currentJob.join()
        if (scanJob === currentJob) scanJob = null
    }

    fun stopScanning() {
        if (_phase.value != LinkPhase.SCANNING) return
        scanJob?.cancel()
        scanJob = null
        capture.cancel()
        setPhase(LinkPhase.IDLE)
    }

    suspend fun submitTypedPayload() {
        if (!canSubmitTypedPayload) return
        submit(typedPayload)
    }

    internal suspend fun submit(payload: String) {
        if (keys.holdsConfirmedMasterKey()) {
            setPhase(LinkPhase.ALREADY_LINKED)
            authLog.notice("device linking refused: this device already holds the master key")
            return
        }
        _error.value = null
        setPhase(LinkPhase.SUBMITTING)
        submissionGeneration += 1
        val attempt = submissionGeneration
        val watchdog =
            scope.launch {
                waitForAnswerTimeout()
                giveUp(attempt)
            }
        try {
            executeScan(payload, attempt)
        } finally {
            watchdog.cancel()
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun executeScan(payload: String, attempt: Int) {
        try {
            val scan =
                executor.await {
                    val result = link.scan(payload)
                    if (closed.get()) {
                        executor.enqueue { runCatching { link.cancel() } }
                    }
                    result
                }
            if (submissionGeneration != attempt) {
                dropLateAnswer()
            } else {
                _sasCode.value = scan.sasCode
                _expiresAt.value = scan.expiresAt
                typedPayload = ""
                setPhase(LinkPhase.CONFIRMING)
                authLog.notice("device linking scan accepted")
                startPolling()
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (raised: LinkingException) {
            if (!reconcile(raised) && submissionGeneration == attempt) {
                record(raised, DeviceLinkingRules.phaseAfterScanFailure(raised))
            }
        } catch (t: Throwable) {
            if (submissionGeneration == attempt) record(t, LinkPhase.FAILED)
        }
    }

    private suspend fun reconcile(raised: LinkingException): Boolean =
        (raised as? LinkingException.Api)?.let { reconcileFailure(it.source) } == true

    private fun giveUp(attempt: Int) {
        if (submissionGeneration != attempt || _phase.value != LinkPhase.SUBMITTING) return
        submissionGeneration += 1
        submitJob = null
        val noAnswer = mapping.linkingNoAnswer
        _error.value = noAnswer
        setPhase(LinkPhase.IDLE)
        authLog.error("device linking scan got no answer", LogDetail.Code(noAnswer.code))
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun dropLateAnswer() {
        authLog.notice("device linking dropped a late scan answer")
        if (_phase.value == LinkPhase.SUBMITTING || _phase.value == LinkPhase.CONFIRMING) return
        try {
            executor.run { link.cancel() }
        } catch (_: Throwable) {
            // Best-effort cleanup of a superseded linking session.
        }
    }

    private fun startPolling() {
        pollJob?.cancel()
        pollJob =
            scope.launch {
                while (isActive) {
                    val waitMs = pollTick() ?: break
                    delay(waitMs)
                }
            }
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun pollTick(): Long? {
        if (_phase.value != LinkPhase.CONFIRMING) return null
        updateMinutesRemaining()
        return try {
            val attempt = submissionGeneration
            val result = executor.await { link.pollOnce() }
            if (closed.get() || attempt != submissionGeneration) null else accept(result)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (raised: LinkingException) {
            val decision = DeviceLinkingRules.pollFailureDecision(raised)
            if (reconcile(raised)) {
                null
            } else if (_phase.value == LinkPhase.FINALIZING) {
                onRecoveryFailure()
                record(raised, LinkPhase.FAILED)
                null
            } else if (decision is PollFailureDecision.RetryAfter) {
                authLog.notice("device linking poll deferred", LogDetail.Code(mapping.userFacing(raised).code))
                decision.waitMs
            } else {
                record(raised, (decision as PollFailureDecision.End).phase)
                null
            }
        } catch (t: Throwable) {
            if (_phase.value == LinkPhase.FINALIZING) onRecoveryFailure()
            record(t, LinkPhase.FAILED)
            null
        }
    }

    private suspend fun accept(result: LinkingPoll): Long? {
        val vaults = when (result) {
            LinkingPoll.AwaitingApproval -> return POLL_INTERVAL_MS

            is LinkingPoll.Linked -> result.vaults

            is LinkingPoll.RecoveryReady -> {
                setPhase(LinkPhase.FINALIZING)
                executor.await { link.finalizeRecovery(result.sessionId) }
                result.vaults
            }
        }
        keys.confirmLinkedKey()
        _vaults.value = vaults
        _isLinked.value = true
        setPhase(LinkPhase.LINKED)
        authLog.notice("vault unlocked by device linking", LogDetail.Count(vaults.size))
        return null
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun stop() {
        if (_phase.value == LinkPhase.FINALIZING) return
        // Let executeScan discard a late answer from the non-cancellable core call.
        stopJobs(cancelSubmission = _phase.value != LinkPhase.SUBMITTING)
        try {
            executor.run { link.cancel() }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Throwable) {
            // Abandonment still resets the screen even if core cleanup threw.
        }
        _sasCode.value = null
        _expiresAt.value = null
        setPhase(LinkPhase.IDLE)
        authLog.notice("device linking abandoned")
    }

    suspend fun startOver() {
        _error.value = null
        stop()
    }

    @Suppress("TooGenericExceptionCaught")
    fun close() {
        closed.set(true)
        val shouldCancelSession =
            _phase.value == LinkPhase.CONFIRMING || _phase.value == LinkPhase.SUBMITTING
        stopJobs(cancelSubmission = true)
        beginJob?.cancel()
        beginJob = null
        if (shouldCancelSession) executor.enqueue { runCatching { link.cancel() } }
    }

    private fun stopJobs(cancelSubmission: Boolean) {
        submissionGeneration += 1
        pollJob?.cancel()
        pollJob = null
        if (cancelSubmission) {
            scanJob?.cancel()
            submitJob?.cancel()
        }
        scanJob = null
        submitJob = null
        capture.cancel()
    }

    private fun setPhase(next: LinkPhase) {
        _phase.value = next
        updateMinutesRemaining()
    }

    private fun updateMinutesRemaining() {
        _minutesRemaining.value = DeviceLinkingRules.minutesRemaining(_expiresAt.value, clock())
    }

    private fun record(raised: Throwable, nextPhase: LinkPhase) {
        val mapped = mapping.userFacing(raised)
        authLog.error("device linking failed", LogDetail.Code(mapped.code))
        _error.value = if (mapped.isUserVisible) mapped else null
        setPhase(nextPhase)
    }

    companion object {
        const val POLL_INTERVAL_MS = DeviceLinkingRules.POLL_INTERVAL_MS
        const val ANSWER_TIMEOUT_MS = DeviceLinkingRules.ANSWER_TIMEOUT_MS
    }
}
