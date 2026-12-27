package com.memrynote.app.features.sync

import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.MetricName
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryDimensionKey
import com.memrynote.app.core.telemetry.TelemetryEventName
import com.memrynote.app.core.telemetry.TelemetryFailure
import com.memrynote.app.core.telemetry.TelemetryMetrics
import com.memrynote.app.core.telemetry.TelemetryResult
import com.memrynote.app.core.telemetry.TelemetrySurface
import com.memrynote.app.core.telemetry.TelemetrySyncState
import com.memrynote.core.ApiException
import com.memrynote.core.AuthException
import com.memrynote.core.FirstSyncSummary
import com.memrynote.core.SyncException
import com.memrynote.core.SyncPassSummary
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

val FirstSyncSummary.recordsApplied: UInt
    get() = metadataApplied + recordPackEntries + reconcilePulled

class SyncTelemetry(
    private val telemetry: Telemetry,
    private val mapping: ErrorMapping,
    private val scope: CoroutineScope,
    private val log: Log = Log.sync
) {
    fun passCompleted(pass: SyncPassSummary, durationMs: Long) {
        val result = if (pass.rejected > 0u) TelemetryResult.FAILED else TelemetryResult.SUCCESS
        telemetry.track(
            name = TelemetryEventName.SYNC_RUN_COMPLETED,
            surface = TelemetrySurface.SYNC,
            action = "full_completed",
            source = "full",
            result = result,
            dimension = TelemetryDimensionKey.TRANSPORT to "record",
            metrics =
                TelemetryMetrics(
                    durationMs = durationMs.coerceAtLeast(0L).toDouble(),
                    itemCount = pass.pulled.toDouble() + pass.pushed.toDouble(),
                    queueCount = pass.pending.toDouble()
                )
        )
    }

    fun passFailed(error: Throwable, durationMs: Long) {
        if (error is CancellationException) return
        val mapped = mapping.userFacing(error)
        val failureDetail = failure(error, retryable = mapped.recourse != UserFacingError.Recourse.BLOCKED)
        log.error("sync pass failed", LogDetail.Code(mapped.code))
        failureDetail.httpStatus?.let { status ->
            log.error("sync pass failed with status", LogDetail.Status(status))
        }
        telemetry.track(
            name = TelemetryEventName.SYNC_ERROR,
            surface = TelemetrySurface.SYNC,
            action = "full_failed",
            source = "full",
            result = TelemetryResult.FAILED,
            errorCode = mapped.code,
            dimension = TelemetryDimensionKey.TRANSPORT to "record",
            metrics = TelemetryMetrics(durationMs = durationMs.coerceAtLeast(0L).toDouble()),
            failure = failureDetail
        )
    }

    fun bootstrapInteractive(summary: FirstSyncSummary, durationMs: Long) {
        if (summary.metadataCorrupt > 0u || summary.bodiesStopped > 0u) {
            log.notice(
                "first sync partial",
                LogDetail.Metric(MetricName("metadata_corrupt_attempts"), summary.metadataCorrupt.toLong()),
                LogDetail.Metric(MetricName("bodies_stopped"), summary.bodiesStopped.toLong()),
                LogDetail.Metric(MetricName("bodies_owed"), summary.bodiesOwed.toLong()),
                LogDetail.Metric(MetricName("bodies"), summary.bodies.toLong()),
                LogDetail.Metric(MetricName("updates"), summary.updates.toLong()),
                LogDetail.Metric(MetricName("record_pack_entries"), summary.recordPackEntries.toLong()),
                LogDetail.Metric(MetricName("reconcile_pulled"), summary.reconcilePulled.toLong()),
                LogDetail.Metric(MetricName("metadata_applied"), summary.metadataApplied.toLong()),
                LogDetail.Metric(MetricName("elevated"), if (summary.elevated) 1L else 0L)
            )
        }
        telemetry.track(
            name = TelemetryEventName.SYNC_BOOTSTRAP,
            surface = TelemetrySurface.SYNC,
            action = "interactive",
            source = "vault_download",
            result = TelemetryResult.SUCCESS,
            metrics =
                TelemetryMetrics(
                    durationMs = durationMs.coerceAtLeast(0L).toDouble(),
                    itemCount = summary.recordsApplied.toDouble(),
                    queueCount = summary.bodiesOwed.toDouble()
                )
        )
    }

    fun vaultOpened(syncs: Boolean) {
        scope.launch {
            telemetry.setSyncState(if (syncs) TelemetrySyncState.ENABLED else TelemetrySyncState.DISABLED)
        }
        if (syncs) {
            telemetry.track(
                name = TelemetryEventName.SYNC_ENABLED,
                surface = TelemetrySurface.SYNC,
                action = "enabled",
                result = TelemetryResult.SUCCESS
            )
        }
    }

    companion object {
        private const val MIN_HTTP_STATUS = 100
        private const val MAX_HTTP_STATUS = 599
        private const val HTTP_UNAUTHORIZED = 401
        private const val HTTP_PAYMENT_REQUIRED = 402
        private const val HTTP_RATE_LIMITED = 429

        fun failure(error: Throwable, retryable: Boolean): TelemetryFailure {
            val api = unwrapApi(error)
            return when (api) {
                is ApiException.Status -> {
                    val code = api.status.toInt()
                    TelemetryFailure(
                        httpStatus = code.takeIf { it in MIN_HTTP_STATUS..MAX_HTTP_STATUS },
                        serverCode = ErrorMapping.serverCode(api.code),
                        retryable = retryable
                    )
                }

                is ApiException.Unauthorized ->
                    TelemetryFailure(
                        httpStatus = HTTP_UNAUTHORIZED,
                        serverCode = ErrorMapping.serverCode(api.code),
                        retryable = retryable
                    )

                is ApiException.PaymentRequired ->
                    TelemetryFailure(
                        httpStatus = HTTP_PAYMENT_REQUIRED,
                        serverCode = ErrorMapping.serverCode(api.code),
                        retryable = retryable
                    )

                is ApiException.RateLimited ->
                    TelemetryFailure(
                        httpStatus = HTTP_RATE_LIMITED,
                        serverCode = null,
                        retryable = retryable
                    )

                is ApiException.Transport,
                is ApiException.Storage,
                is ApiException.DeviceRevoked,
                is ApiException.DeviceLimitReached,
                is ApiException.WritesDisabled,
                is ApiException.UpgradeRequired,
                is ApiException.BootstrapUnavailable,
                is ApiException.MalformedResponse,
                is ApiException.InvalidClientIdentity,
                is ApiException.BillingPortalUnavailable,
                is ApiException.NoMasterKey,
                null -> TelemetryFailure(retryable = retryable)
            }
        }

        private fun unwrapApi(error: Throwable): ApiException? = when (error) {
            is ApiException -> error
            is SyncException.Api -> error.source
            is AuthException.Api -> error.source
            else -> null
        }
    }
}
