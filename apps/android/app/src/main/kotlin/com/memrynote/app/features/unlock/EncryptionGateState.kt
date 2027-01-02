package com.memrynote.app.features.unlock

import com.memrynote.core.BillingStatus
import com.memrynote.core.EncryptionKeyState
import java.time.Instant
import java.util.Locale

enum class GatePendingKind {
    SETUP,
    UNLOCK
}

sealed interface GatePhase {
    data object Checking : GatePhase

    data class Resolved(val state: EncryptionGateState) : GatePhase
}

sealed interface GatePresentation {
    data object Checking : GatePresentation

    data class Setup(val planName: String?) : GatePresentation

    data object Unlock : GatePresentation

    data class Vaults(val allowsSync: Boolean, val gateState: EncryptionGateState) : GatePresentation

    companion object {
        fun of(phase: GatePhase, dismissedForSession: Boolean, userRequestedGate: Boolean): GatePresentation =
            when (phase) {
                GatePhase.Checking -> Checking

                is GatePhase.Resolved -> {
                    val gate = phase.state
                    val showGate = !dismissedForSession || userRequestedGate
                    when (gate) {
                        is EncryptionGateState.Held,
                        EncryptionGateState.OfflineConfirmed,
                        EncryptionGateState.NotRequired -> Vaults(allowsSync = false, gateState = gate)

                        EncryptionGateState.Ready -> Vaults(allowsSync = true, gateState = gate)

                        is EncryptionGateState.SetupNeeded ->
                            if (showGate) {
                                Setup(planName = gate.planName)
                            } else {
                                Vaults(allowsSync = false, gateState = gate)
                            }

                        EncryptionGateState.UnlockNeeded ->
                            if (showGate) {
                                Unlock
                            } else {
                                Vaults(allowsSync = false, gateState = gate)
                            }
                    }
                }
            }
    }
}

/**
 * Whether a signed-in account requires E2EE recovery key setup or unlock
 * before cloud sync may run.
 */
sealed interface EncryptionGateState {
    sealed interface Held : EncryptionGateState

    data object VerificationRequired : Held

    data object RecoveryRequired : Held

    data object OfflineConfirmed : EncryptionGateState

    data object NotRequired : EncryptionGateState

    data class SetupNeeded(val planName: String?) : EncryptionGateState

    data object UnlockNeeded : EncryptionGateState

    data object Ready : EncryptionGateState

    val allowsSync: Boolean
        get() = this is Ready

    val isPending: Boolean
        get() = pendingKind != null

    val pendingKind: GatePendingKind?
        get() =
            when (this) {
                is SetupNeeded -> GatePendingKind.SETUP

                UnlockNeeded -> GatePendingKind.UNLOCK

                NotRequired,
                OfflineConfirmed,
                is Held,
                Ready -> null
            }

    companion object {
        fun resolve(
            billing: BillingStatus?,
            hasMasterKey: Boolean,
            isMasterKeyConfirmed: Boolean,
            now: Instant = Instant.now()
        ): EncryptionGateState = when {
            billing == null -> if (hasMasterKey && isMasterKeyConfirmed) OfflineConfirmed else NotRequired

            !isPaidActive(billing, now) -> NotRequired

            billing.encryptionKeyState == EncryptionKeyState.UNCONFIGURED ->
                SetupNeeded(planName = displayPlanName(billing.plan))

            hasMasterKey -> if (isMasterKeyConfirmed) Ready else NotRequired

            else -> UnlockNeeded
        }

        private const val MILLIS_THRESHOLD_EPOCH = 10_000_000_000L
        private const val MILLIS_PER_SECOND = 1_000L

        internal fun normalizedExpiryEpochSeconds(raw: Long?): Long? {
            if (raw == null || raw <= 0L) return null
            return if (raw > MILLIS_THRESHOLD_EPOCH) raw / MILLIS_PER_SECOND else raw
        }

        fun isPaidActive(billing: BillingStatus, now: Instant = Instant.now()): Boolean {
            val expiry = normalizedExpiryEpochSeconds(billing.expiresAt)
            return billing.plan != "free" &&
                billing.status == "active" &&
                (expiry == null || expiry > now.epochSecond)
        }

        fun displayPlanName(plan: String): String? {
            if (plan.isEmpty() || plan == "free") return null
            return when (plan) {
                "plus" -> "Plus"
                "pro" -> "Pro"
                "believer" -> "Believer"
                else -> plan.replaceFirstChar { it.titlecase(Locale.ROOT) }
            }
        }
    }
}
