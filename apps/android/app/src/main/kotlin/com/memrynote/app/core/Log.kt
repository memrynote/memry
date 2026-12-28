package com.memrynote.app.core

import com.memrynote.app.BuildConfig
import java.util.concurrent.atomic.AtomicReference

@JvmInline
value class ErrorCode(val text: String)

@JvmInline
value class MetricName(val text: String)

enum class LogLevel {
    DEBUG,
    INFO,
    NOTICE,
    ERROR,
    FAULT
}

sealed interface LogDetail {
    data class Code(val code: ErrorCode) : LogDetail

    data class Count(val value: Int) : LogDetail

    data class Milliseconds(val value: Long) : LogDetail

    data class Status(val value: Int) : LogDetail

    data class Metric(val name: MetricName, val value: Long) : LogDetail

    val rendered: String
        get() =
            when (this) {
                is Code -> "code=${code.text}"
                is Count -> "count=$value"
                is Milliseconds -> "ms=$value"
                is Status -> "status=$value"
                is Metric -> "${name.text}=$value"
            }
}

enum class LogSubsystem(val tagSuffix: String) {
    APP("app"),
    CORE("core"),
    AUTH("auth"),
    SECURE_STORE("secureStore"),
    STORAGE("storage"),
    SYNC("sync"),
    TRANSPORT("transport"),
    CAPTURE("capture"),
    INTERFACE("interface")
}

class Log private constructor(
    private val sink: (level: LogLevel, line: String) -> Unit,
    private val isDebuggable: () -> Boolean,
    private val subsystem: LogSubsystem?,
    private val telemetryReporter: ((message: String, code: ErrorCode?, subsystem: LogSubsystem) -> Unit)?
) {
    fun debug(message: String, detail: LogDetail? = null) {
        if (!isDebuggable()) return
        sink(LogLevel.DEBUG, formatLine(message, detail))
    }

    fun info(message: String, detail: LogDetail? = null) {
        if (!isDebuggable()) return
        sink(LogLevel.INFO, formatLine(message, detail))
    }

    fun notice(message: String, detail: LogDetail? = null) {
        sink(LogLevel.NOTICE, formatLine(message, detail))
    }

    fun notice(message: String, first: LogDetail, second: LogDetail, vararg rest: LogDetail) {
        sink(LogLevel.NOTICE, formatLine(message, listOf(first, second) + rest))
    }

    fun error(message: String, detail: LogDetail? = null) {
        sink(LogLevel.ERROR, formatLine(message, detail))
        report(message, detail)
    }

    fun fault(message: String, detail: LogDetail? = null) {
        sink(LogLevel.FAULT, formatLine(message, detail))
        report(message, detail)
    }

    private fun report(message: String, detail: LogDetail?) {
        val currentSubsystem = subsystem ?: return
        val reporter = telemetryReporter ?: processTelemetryReporter.get() ?: return
        val code = (detail as? LogDetail.Code)?.code
        reporter(message, code, currentSubsystem)
    }

    companion object {
        private val processTelemetryReporter =
            AtomicReference<((String, ErrorCode?, LogSubsystem) -> Unit)?>(null)

        val app: Log = production(LogSubsystem.APP)
        val core: Log = production(LogSubsystem.CORE)
        val auth: Log = production(LogSubsystem.AUTH)
        val secureStore: Log = production(LogSubsystem.SECURE_STORE)
        val storage: Log = production(LogSubsystem.STORAGE)
        val sync: Log = production(LogSubsystem.SYNC)
        val transport: Log = production(LogSubsystem.TRANSPORT)
        val capture: Log = production(LogSubsystem.CAPTURE)
        val `interface`: Log = production(LogSubsystem.INTERFACE)

        fun attachTelemetry(reporter: (message: String, code: ErrorCode?, subsystem: LogSubsystem) -> Unit) {
            processTelemetryReporter.set(reporter)
        }

        fun capturing(
            isDebuggable: Boolean = true,
            subsystem: LogSubsystem? = null,
            telemetryReporter: ((message: String, code: ErrorCode?, subsystem: LogSubsystem) -> Unit)? = null,
            sink: (level: LogLevel, line: String) -> Unit
        ): Log = Log(
            sink = sink,
            isDebuggable = { isDebuggable },
            subsystem = subsystem,
            telemetryReporter = telemetryReporter
        )

        internal fun formatLine(message: String, detail: LogDetail?): String =
            if (detail == null) message else "$message [${detail.rendered}]"

        internal fun formatLine(message: String, details: List<LogDetail>): String = if (details.isEmpty()) {
            message
        } else {
            "$message [${details.joinToString(" ") { it.rendered }}]"
        }

        private fun production(subsystem: LogSubsystem): Log {
            val tag = "memry.${subsystem.tagSuffix}"
            return Log(
                sink = { level, line ->
                    android.util.Log.println(priorityFor(level), tag, line)
                },
                isDebuggable = { BuildConfig.DEBUG },
                subsystem = subsystem,
                telemetryReporter = null
            )
        }

        private fun priorityFor(level: LogLevel): Int = when (level) {
            LogLevel.DEBUG -> android.util.Log.VERBOSE
            LogLevel.INFO -> android.util.Log.DEBUG
            LogLevel.NOTICE -> android.util.Log.INFO
            LogLevel.ERROR -> android.util.Log.ERROR
            LogLevel.FAULT -> android.util.Log.ASSERT
        }
    }
}
