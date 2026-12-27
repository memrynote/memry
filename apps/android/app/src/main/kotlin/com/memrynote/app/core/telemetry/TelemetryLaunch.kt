package com.memrynote.app.core.telemetry

import com.memrynote.app.core.DevicePrefs
import java.util.Locale
import java.util.TimeZone
import java.util.UUID

object TelemetryLaunch {
    private const val MAX_VERSION_LENGTH = 32
    private const val MAX_LOCALE_LENGTH = 16
    private const val MILLIS_PER_MINUTE = 60_000
    private const val INSTRUMENTATION_CLASS = "androidx.test.platform.app.InstrumentationRegistry"

    suspend fun start(
        prefs: DevicePrefs,
        versionName: String,
        environmentName: String,
        telemetry: Telemetry,
        underTest: Boolean = isUnderTest()
    ) {
        val installId =
            prefs.get(DevicePrefs.Keys.telemetryInstallId)
                ?: UUID.randomUUID().toString().lowercase(Locale.ROOT).also { created ->
                    prefs.set(DevicePrefs.Keys.telemetryInstallId, created)
                }

        val appVersion = versionName.ifEmpty { "0" }.take(MAX_VERSION_LENGTH)
        val previousVersion = prefs.get(DevicePrefs.Keys.telemetryLastRunVersion)
        prefs.set(DevicePrefs.Keys.telemetryLastRunVersion, appVersion)

        val buildChannel = buildChannelFor(environmentName)
        val locale = Locale.getDefault().toLanguageTag().ifEmpty { "en" }.take(MAX_LOCALE_LENGTH)
        val timezoneOffsetMinutes = TimeZone.getDefault().getOffset(System.currentTimeMillis()) / MILLIS_PER_MINUTE

        val context =
            TelemetryContext(
                installId = installId,
                sessionId = UUID.randomUUID().toString().lowercase(Locale.ROOT),
                appVersion = appVersion,
                buildChannel = buildChannel,
                locale = locale,
                timezoneOffsetMinutes = timezoneOffsetMinutes
            )

        val debugOptIn = prefs.get(DevicePrefs.Keys.debugTelemetry) == true
        val allowed = !underTest && (buildChannel == CHANNEL_PRODUCTION || debugOptIn)
        val enabled = prefs.get(DevicePrefs.Keys.settingsUsageMetrics) ?: true
        telemetry.start(
            context = context,
            allowed = allowed,
            enabled = enabled,
            previousVersion = previousVersion
        )
    }

    internal fun buildChannelFor(environmentName: String): String = when (environmentName) {
        CHANNEL_PRODUCTION -> CHANNEL_PRODUCTION
        CHANNEL_STAGING -> CHANNEL_STAGING
        else -> CHANNEL_DEVELOPMENT
    }

    fun isUnderTest(): Boolean = try {
        Class.forName(INSTRUMENTATION_CLASS)
        true
    } catch (_: ClassNotFoundException) {
        false
    }

    private const val CHANNEL_PRODUCTION = "production"
    private const val CHANNEL_STAGING = "staging"
    private const val CHANNEL_DEVELOPMENT = "development"
}
