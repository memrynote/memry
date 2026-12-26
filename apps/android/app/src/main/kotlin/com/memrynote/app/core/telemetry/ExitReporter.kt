package com.memrynote.app.core.telemetry

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import com.memrynote.app.core.DevicePrefs

data class ProcessExitRecord(val reason: Int, val status: Int, val timestampMs: Long)

fun interface ProcessExitSource {
    fun historicalExits(): List<ProcessExitRecord>
}

class AndroidProcessExitSource(private val context: Context) : ProcessExitSource {
    override fun historicalExits(): List<ProcessExitRecord> {
        val manager = context.getSystemService(ActivityManager::class.java) ?: return emptyList()
        return manager.getHistoricalProcessExitReasons(context.packageName, ALL_PIDS, MAX_EXIT_REASONS).map { info ->
            ProcessExitRecord(
                reason = info.reason,
                status = info.status,
                timestampMs = info.timestamp
            )
        }
    }

    companion object {
        private const val ALL_PIDS = 0
        private const val MAX_EXIT_REASONS = 16
    }
}

class ExitReporter(
    private val source: ProcessExitSource,
    private val prefs: DevicePrefs,
    private val telemetry: Telemetry,
    private val clock: TelemetryClock = TelemetryClock { System.currentTimeMillis() }
) {
    suspend fun report() {
        val lastTimestamp = prefs.get(DevicePrefs.Keys.telemetryLastExitTimestamp) ?: 0L
        val fresh = source.historicalExits().filter { it.timestampMs > lastTimestamp }
        if (fresh.isEmpty()) return

        val newestTimestamp = fresh.maxOf { it.timestampMs }
        prefs.set(DevicePrefs.Keys.telemetryLastExitTimestamp, newestTimestamp)
        prefs.awaitPendingWrites()

        var recorded = false
        for (entry in fresh.sortedBy { it.timestampMs }) {
            val event = eventFor(entry) ?: continue
            telemetry.record(event)
            recorded = true
        }
        if (recorded) {
            telemetry.persistNow()
        }
    }

    private fun eventFor(entry: ProcessExitRecord): TelemetryEvent? = when (entry.reason) {
        ApplicationExitInfo.REASON_CRASH ->
            TelemetryEvent.make(
                name = TelemetryEventName.APP_CRASHED,
                surface = TelemetrySurface.APP,
                action = "unclean_shutdown",
                result = TelemetryResult.FAILED,
                nowMs = clock.nowMs()
            ).copy(source = EXIT_SOURCE, errorCode = CODE_JAVA_CRASH)

        ApplicationExitInfo.REASON_CRASH_NATIVE ->
            TelemetryEvent.make(
                name = TelemetryEventName.APP_CRASHED,
                surface = TelemetrySurface.APP,
                action = "unclean_shutdown",
                result = TelemetryResult.FAILED,
                nowMs = clock.nowMs()
            ).copy(source = EXIT_SOURCE, errorCode = "NATIVE_CRASH:SIG${entry.status}")

        ApplicationExitInfo.REASON_ANR ->
            TelemetryEvent.make(
                name = TelemetryEventName.APP_ERROR_SEEN,
                surface = TelemetrySurface.APP,
                action = "hang",
                result = TelemetryResult.FAILED,
                nowMs = clock.nowMs()
            ).copy(source = EXIT_SOURCE, errorCode = CODE_APP_HANG)

        else -> null
    }

    companion object {
        private const val EXIT_SOURCE = "exit_info"
        private const val CODE_JAVA_CRASH = "JAVA_CRASH"
        private const val CODE_APP_HANG = "APP_HANG"
    }
}
