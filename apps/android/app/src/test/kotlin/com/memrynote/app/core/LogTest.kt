package com.memrynote.app.core

import org.junit.Assert.assertEquals
import org.junit.Test

class LogTest {
    @Test
    fun formatsEachLogDetailVariant() {
        val lines = mutableListOf<Pair<LogLevel, String>>()
        val log = Log.capturing { level, line -> lines.add(level to line) }

        log.notice("plain")
        log.notice("with code", LogDetail.Code(ErrorCode("api.rateLimited")))
        log.notice("with count", LogDetail.Count(12))
        log.notice("with ms", LogDetail.Milliseconds(450L))
        log.notice("with status", LogDetail.Status(503))

        assertEquals(
            listOf(
                LogLevel.NOTICE to "plain",
                LogLevel.NOTICE to "with code [code=api.rateLimited]",
                LogLevel.NOTICE to "with count [count=12]",
                LogLevel.NOTICE to "with ms [ms=450]",
                LogLevel.NOTICE to "with status [status=503]"
            ),
            lines
        )
    }

    @Test
    fun debugAndInfoAreSilentWhenNotDebuggable() {
        val lines = mutableListOf<Pair<LogLevel, String>>()
        val log = Log.capturing(isDebuggable = false) { level, line -> lines.add(level to line) }

        log.debug("hidden debug")
        log.info("hidden info")
        log.notice("visible notice")
        log.error("visible error")
        log.fault("visible fault")

        assertEquals(
            listOf(
                LogLevel.NOTICE to "visible notice",
                LogLevel.ERROR to "visible error",
                LogLevel.FAULT to "visible fault"
            ),
            lines
        )
    }

    @Test
    fun errorAndFaultReachTelemetrySinkWithCodeAndSubsystem() {
        val reported = mutableListOf<Triple<String, ErrorCode?, LogSubsystem>>()
        val log =
            Log.capturing(
                isDebuggable = true,
                subsystem = LogSubsystem.SYNC,
                telemetryReporter = { msg, code, subsystem -> reported.add(Triple(msg, code, subsystem)) }
            ) { _, _ -> }

        log.notice("not reported", LogDetail.Code(ErrorCode("sync.locked")))
        log.error("sync failed", LogDetail.Code(ErrorCode("sync.locked")))
        log.fault("sync invariant broken")

        assertEquals(
            listOf(
                Triple("sync failed", ErrorCode("sync.locked"), LogSubsystem.SYNC),
                Triple("sync invariant broken", null, LogSubsystem.SYNC)
            ),
            reported
        )
    }
}
