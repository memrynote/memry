package com.memrynote.app.app

import android.net.Uri
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryDimensionKey
import com.memrynote.app.core.telemetry.TelemetryEventName
import com.memrynote.app.core.telemetry.TelemetrySurface
import java.net.URI
import java.util.Locale

enum class TelemetryPage(val surface: TelemetrySurface, val objectType: String) {
    HOME(TelemetrySurface.HOME, "home"),
    NOTES(TelemetrySurface.NOTES, "notes"),
    INBOX(TelemetrySurface.INBOX, "inbox"),
    TASKS(TelemetrySurface.TASKS, "tasks"),
    JOURNAL(TelemetrySurface.JOURNAL, "journal"),
    CALENDAR(TelemetrySurface.CALENDAR, "calendar"),
    MORE(TelemetrySurface.SETTINGS, "settings")
}

fun pageViewed(page: TelemetryPage, telemetry: Telemetry) {
    when (page) {
        TelemetryPage.HOME ->
            telemetry.track(TelemetryEventName.PAGE_VIEWED, TelemetrySurface.HOME, "viewed", objectType = "home")

        TelemetryPage.NOTES ->
            telemetry.track(TelemetryEventName.PAGE_VIEWED, TelemetrySurface.NOTES, "viewed", objectType = "notes")

        TelemetryPage.INBOX ->
            telemetry.track(TelemetryEventName.PAGE_VIEWED, TelemetrySurface.INBOX, "viewed", objectType = "inbox")

        TelemetryPage.TASKS ->
            telemetry.track(TelemetryEventName.PAGE_VIEWED, TelemetrySurface.TASKS, "viewed", objectType = "tasks")

        TelemetryPage.JOURNAL ->
            telemetry.track(TelemetryEventName.PAGE_VIEWED, TelemetrySurface.JOURNAL, "viewed", objectType = "journal")

        TelemetryPage.CALENDAR ->
            telemetry.track(
                TelemetryEventName.PAGE_VIEWED,
                TelemetrySurface.CALENDAR,
                "viewed",
                objectType = "calendar"
            )

        TelemetryPage.MORE ->
            telemetry.track(
                TelemetryEventName.PAGE_VIEWED,
                TelemetrySurface.SETTINGS,
                "viewed",
                objectType = "settings"
            )
    }
}

object DeepLinkTelemetry {
    private const val MEMRY_SCHEME = "memry"

    fun opened(uri: Uri, telemetry: Telemetry) {
        opened(scheme = uri.scheme, host = uri.host, path = uri.path, telemetry = telemetry)
    }

    fun opened(uri: URI, telemetry: Telemetry) {
        opened(scheme = uri.scheme, host = uri.host, path = uri.path, telemetry = telemetry)
    }

    fun target(uri: Uri): String = target(host = uri.host, path = uri.path)

    fun target(uri: URI): String = target(host = uri.host, path = uri.path)

    private fun opened(scheme: String?, host: String?, path: String?, telemetry: Telemetry) {
        if (scheme?.lowercase(Locale.ROOT) != MEMRY_SCHEME) return
        telemetry.track(
            name = TelemetryEventName.DEEP_LINK_OPENED,
            surface = TelemetrySurface.APP,
            action = "opened",
            dimension = TelemetryDimensionKey.TARGET to target(host = host, path = path)
        )
    }

    private val HOST_TARGETS: Set<String> =
        setOf(
            "calendar",
            "task",
            "project",
            "note",
            "notes",
            "journal",
            "inbox",
            "tasks",
            "search",
            "capture",
            "new",
            "open",
            "pair",
            "oauth"
        )

    internal fun target(host: String?, path: String?): String {
        val normalizedHost = host?.lowercase(Locale.ROOT)
        val normalizedPath = path.orEmpty()
        return when {
            normalizedHost != null && normalizedHost in HOST_TARGETS -> normalizedHost

            normalizedHost == "billing" ->
                when (normalizedPath) {
                    "/start" -> "billing_start"
                    "/complete" -> "billing_complete"
                    else -> "billing"
                }

            normalizedPath.startsWith("/oauth") -> "oauth"

            else -> "unknown"
        }
    }
}
