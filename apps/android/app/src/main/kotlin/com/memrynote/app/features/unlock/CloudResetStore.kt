package com.memrynote.app.features.unlock

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.memrynote.app.R
import com.memrynote.app.core.CoreExecutor
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.AuthState
import com.memrynote.core.CloudResetStatus
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

class CloudResetStore(
    private val session: AuthSessionInterface,
    private val executor: CoreExecutor,
    private val scope: CoroutineScope,
    private val onSessionExpired: () -> Unit
) {
    enum class Step { CHECKING, OPTIONS, REVIEW, CODE, CONFIRM, WAITING, DELETING, CANCELED, COMPLETED, NEEDS_VAULT }

    enum class Check { MANUAL, UNLOCK, VAULTS }

    var visible by mutableStateOf(false)
        private set
    var busy by mutableStateOf(false)
        private set
    var step by mutableStateOf(Step.OPTIONS)
        private set
    var error by mutableStateOf<Int?>(null)
        private set
    var input by mutableStateOf("")
    var deadline by mutableStateOf(0L)
        private set
    private val created = MutableStateFlow<String?>(null)
    val createdVault = created.asStateFlow()
    private var challenge = ""
    private var code = ""
    private var request = ""

    fun open() {
        step = Step.CHECKING
        visible = true
        checkStatus()
    }

    fun close() {
        if (busy) return
        input = ""
        code = ""
        challenge = ""
        visible = false
        error = null
        step = Step.OPTIONS
    }

    fun review() {
        step = Step.REVIEW
    }

    fun checkStatus(check: Check = Check.MANUAL, reconnect: Boolean = false) {
        if (check == Check.UNLOCK && visible) return
        run(R.string.cloud_reset_status_error) {
            if (reconnect) executor.await { session.refresh() }
            val status = executor.await { session.cloudResetStatus() }
            val pending = status is CloudResetStatus.Scheduled || status == CloudResetStatus.Deleting
            if (check == Check.UNLOCK && !visible && !pending) return@run
            accept(status)
            visible = check != Check.VAULTS || status != CloudResetStatus.None
        }
    }

    fun send() = run(R.string.cloud_reset_send_error) {
        challenge = executor.await { session.requestCloudResetCode() }.challengeId
        code = ""
        input = ""
        step = Step.CODE
    }

    fun confirm() {
        code = input
        input = ""
        step = Step.CONFIRM
    }

    fun schedule() = run(R.string.cloud_reset_confirm_error) {
        val confirmation = input
        accept(executor.await { session.scheduleCloudReset(challenge, code, confirmation) })
    }

    fun createVault() = run(R.string.cloud_reset_status_error) {
        created.value = executor.await { session.createFreshVault() }
        visible = false
    }

    fun cancel() = run(R.string.cloud_reset_cancel_error) {
        accept(executor.await { session.cancelCloudReset(request) })
    }

    private fun accept(status: CloudResetStatus) {
        input = ""
        code = ""
        step = when (status) {
            CloudResetStatus.None -> if (step == Step.WAITING) Step.CANCELED else Step.OPTIONS

            is CloudResetStatus.Scheduled -> {
                request = status.requestId
                deadline = status.deleteAt
                Step.WAITING
            }

            CloudResetStatus.Deleting -> Step.DELETING

            CloudResetStatus.Completed -> Step.COMPLETED

            CloudResetStatus.NeedsVault -> Step.NEEDS_VAULT
        }
    }

    private fun run(message: Int, action: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            try {
                action()
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (_: com.memrynote.core.AuthException) {
                if (executor.run { session.state() } is AuthState.SessionExpired) {
                    onSessionExpired()
                } else {
                    error = message
                }
            } finally {
                busy = false
            }
        }
    }
}
