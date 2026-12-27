package com.memrynote.app.core.telemetry

import android.os.Build
import com.memrynote.app.core.LogSubsystem
import com.memrynote.core.AuthState
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@OptIn(ExperimentalSerializationApi::class)
val TelemetryJson: Json =
    Json {
        explicitNulls = false
        encodeDefaults = true
    }

@Serializable
enum class TelemetryEventName {
    @SerialName("app_started")
    APP_STARTED,

    @SerialName("app_backgrounded")
    APP_BACKGROUNDED,

    @SerialName("app_active_heartbeat")
    APP_ACTIVE_HEARTBEAT,

    @SerialName("app_update_installed")
    APP_UPDATE_INSTALLED,

    @SerialName("app_error_seen")
    APP_ERROR_SEEN,

    @SerialName("app_crashed")
    APP_CRASHED,

    @SerialName("onboarding_started")
    ONBOARDING_STARTED,

    @SerialName("onboarding_completed")
    ONBOARDING_COMPLETED,

    @SerialName("vault_created")
    VAULT_CREATED,

    @SerialName("vault_opened")
    VAULT_OPENED,

    @SerialName("page_viewed")
    PAGE_VIEWED,

    @SerialName("note_created")
    NOTE_CREATED,

    @SerialName("note_opened")
    NOTE_OPENED,

    @SerialName("note_updated")
    NOTE_UPDATED,

    @SerialName("note_deleted")
    NOTE_DELETED,

    @SerialName("journal_opened")
    JOURNAL_OPENED,

    @SerialName("journal_updated")
    JOURNAL_UPDATED,

    @SerialName("task_created")
    TASK_CREATED,

    @SerialName("task_completed")
    TASK_COMPLETED,

    @SerialName("task_reopened")
    TASK_REOPENED,

    @SerialName("task_updated")
    TASK_UPDATED,

    @SerialName("task_deleted")
    TASK_DELETED,

    @SerialName("project_created")
    PROJECT_CREATED,

    @SerialName("project_opened")
    PROJECT_OPENED,

    @SerialName("project_updated")
    PROJECT_UPDATED,

    @SerialName("project_archived")
    PROJECT_ARCHIVED,

    @SerialName("project_deleted")
    PROJECT_DELETED,

    @SerialName("inbox_captured")
    INBOX_CAPTURED,

    @SerialName("inbox_filed")
    INBOX_FILED,

    @SerialName("inbox_archived")
    INBOX_ARCHIVED,

    @SerialName("inbox_snoozed")
    INBOX_SNOOZED,

    @SerialName("search_opened")
    SEARCH_OPENED,

    @SerialName("search_performed")
    SEARCH_PERFORMED,

    @SerialName("search_result_opened")
    SEARCH_RESULT_OPENED,

    @SerialName("calendar_event_created")
    CALENDAR_EVENT_CREATED,

    @SerialName("calendar_event_updated")
    CALENDAR_EVENT_UPDATED,

    @SerialName("calendar_event_deleted")
    CALENDAR_EVENT_DELETED,

    @SerialName("calendar_google_connected")
    CALENDAR_GOOGLE_CONNECTED,

    @SerialName("calendar_google_disconnected")
    CALENDAR_GOOGLE_DISCONNECTED,

    @SerialName("readwise_connected")
    READWISE_CONNECTED,

    @SerialName("readwise_disconnected")
    READWISE_DISCONNECTED,

    @SerialName("setting_changed")
    SETTING_CHANGED,

    @SerialName("sync_enabled")
    SYNC_ENABLED,

    @SerialName("sync_run_completed")
    SYNC_RUN_COMPLETED,

    @SerialName("sync_error")
    SYNC_ERROR,

    @SerialName("sync_bootstrap")
    SYNC_BOOTSTRAP,

    @SerialName("voice_recording_completed")
    VOICE_RECORDING_COMPLETED,

    @SerialName("transcription_completed")
    TRANSCRIPTION_COMPLETED,

    @SerialName("tag_created")
    TAG_CREATED,

    @SerialName("tag_renamed")
    TAG_RENAMED,

    @SerialName("tag_deleted")
    TAG_DELETED,

    @SerialName("tag_merged")
    TAG_MERGED,

    @SerialName("reminder_created")
    REMINDER_CREATED,

    @SerialName("reminder_deleted")
    REMINDER_DELETED,

    @SerialName("deep_link_opened")
    DEEP_LINK_OPENED,

    @SerialName("canvas_created")
    CANVAS_CREATED,

    @SerialName("canvas_opened")
    CANVAS_OPENED,

    @SerialName("canvas_deleted")
    CANVAS_DELETED
}

@Serializable
enum class TelemetrySurface {
    @SerialName("app")
    APP,

    @SerialName("home")
    HOME,

    @SerialName("onboarding")
    ONBOARDING,

    @SerialName("vault")
    VAULT,

    @SerialName("notes")
    NOTES,

    @SerialName("journal")
    JOURNAL,

    @SerialName("tasks")
    TASKS,

    @SerialName("inbox")
    INBOX,

    @SerialName("calendar")
    CALENDAR,

    @SerialName("search")
    SEARCH,

    @SerialName("settings")
    SETTINGS,

    @SerialName("sync")
    SYNC,

    @SerialName("voice")
    VOICE,

    @SerialName("updater")
    UPDATER,

    @SerialName("canvas")
    CANVAS,

    @SerialName("projects")
    PROJECTS,

    @SerialName("tags")
    TAGS
}

@Serializable
enum class TelemetryResult {
    @SerialName("success")
    SUCCESS,

    @SerialName("failed")
    FAILED,

    @SerialName("canceled")
    CANCELED,

    @SerialName("skipped")
    SKIPPED
}

@Serializable
enum class TelemetryDimensionKey(val wireName: String) {
    @SerialName("capture_type")
    CAPTURE_TYPE("capture_type"),

    @SerialName("changed_fields")
    CHANGED_FIELDS("changed_fields"),

    @SerialName("decision")
    DECISION("decision"),

    @SerialName("filed_action")
    FILED_ACTION("filed_action"),

    @SerialName("format")
    FORMAT("format"),

    @SerialName("from_version")
    FROM_VERSION("from_version"),

    @SerialName("itemType")
    ITEM_TYPE("itemType"),

    @SerialName("note_bucket")
    NOTE_BUCKET("note_bucket"),

    @SerialName("prior_app_version")
    PRIOR_APP_VERSION("prior_app_version"),

    @SerialName("result_bucket")
    RESULT_BUCKET("result_bucket"),

    @SerialName("setting")
    SETTING("setting"),

    @SerialName("size_bucket")
    SIZE_BUCKET("size_bucket"),

    @SerialName("skip_reason")
    SKIP_REASON("skip_reason"),

    @SerialName("target")
    TARGET("target"),

    @SerialName("transport")
    TRANSPORT("transport"),

    @SerialName("value")
    VALUE("value")
}

@Serializable
data class TelemetryMetrics(
    val durationMs: Double? = null,
    val itemCount: Double? = null,
    val byteCount: Double? = null,
    val queueCount: Double? = null,
    val resultCount: Double? = null,
    val retryCount: Double? = null,
    val activeSeconds: Double? = null,
    val value: Double? = null
)

@Serializable
data class TelemetryFailure(val httpStatus: Int? = null, val serverCode: String? = null, val retryable: Boolean? = null)

@Serializable
data class TelemetryErrorDetail(val message: String)

@Serializable
data class TelemetryEvent(
    val id: String,
    val name: TelemetryEventName,
    val occurredAt: String,
    val surface: TelemetrySurface,
    val action: String,
    val objectType: String? = null,
    val source: String? = null,
    val result: TelemetryResult? = null,
    val errorCode: String? = null,
    val dimensions: Map<String, String>? = null,
    val metrics: TelemetryMetrics? = null,
    val error: TelemetryErrorDetail? = null,
    val failure: TelemetryFailure? = null
) {
    companion object {
        private const val MAX_SAFE_VALUE_LENGTH = 64
        private val ISO_FORMATTER: DateTimeFormatter =
            DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT)
                .withZone(ZoneOffset.UTC)
        private val UUID_PATTERN =
            Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", RegexOption.IGNORE_CASE)

        fun make(
            name: TelemetryEventName,
            surface: TelemetrySurface,
            action: String,
            result: TelemetryResult? = null,
            nowMs: Long = System.currentTimeMillis()
        ): TelemetryEvent = TelemetryEvent(
            id = UUID.randomUUID().toString().lowercase(Locale.ROOT),
            name = name,
            occurredAt = ISO_FORMATTER.format(Instant.ofEpochMilli(nowMs)),
            surface = surface,
            action = action,
            result = result
        )

        fun dimension(key: TelemetryDimensionKey, value: String): Map<String, String>? =
            if (isSafeDimensionValue(value)) {
                mapOf(key.wireName to value)
            } else {
                null
            }

        internal fun isSafeDimensionValue(value: String): Boolean = value.isNotEmpty() &&
            value.length <= MAX_SAFE_VALUE_LENGTH &&
            !value.contains("@") &&
            !value.contains("://") &&
            !value.contains("/") &&
            !value.contains("\\") &&
            !UUID_PATTERN.containsMatchIn(value)

        fun errorCodeFor(message: String): String = message
            .map { ch -> if (ch.isLetterOrDigit()) ch else '_' }
            .joinToString(separator = "")
            .take(MAX_SAFE_VALUE_LENGTH)
    }
}

@Serializable
enum class TelemetryAuthState {
    @SerialName("anonymous")
    ANONYMOUS,

    @SerialName("signed_in")
    SIGNED_IN,

    @SerialName("signed_out")
    SIGNED_OUT;

    companion object {
        fun from(state: AuthState): TelemetryAuthState = when (state) {
            is AuthState.Registered,
            is AuthState.Refreshing -> SIGNED_IN

            is AuthState.SignedOut,
            is AuthState.AwaitingOtp,
            is AuthState.AwaitingProviderToken,
            is AuthState.SetupPending,
            is AuthState.SetupExpired,
            is AuthState.SessionExpired,
            is AuthState.Revoked -> SIGNED_OUT
        }
    }
}

@Serializable
enum class TelemetrySyncState {
    @SerialName("disabled")
    DISABLED,

    @SerialName("enabled")
    ENABLED,

    @SerialName("unknown")
    UNKNOWN
}

data class TelemetryContext(
    val installId: String,
    val sessionId: String,
    val appVersion: String,
    val buildChannel: String,
    val locale: String,
    val timezoneOffsetMinutes: Int,
    val arch: String = currentArch()
) {
    companion object {
        private const val MAX_ARCH_LENGTH = 32

        fun currentArch(): String = mapAbiToArch(Build.SUPPORTED_ABIS?.firstOrNull())

        internal fun mapAbiToArch(abi: String?): String = when (abi) {
            "arm64-v8a" -> "arm64"
            "x86_64" -> "x64"
            "armeabi-v7a" -> "arm"
            "x86" -> "x86"
            else -> abi?.takeIf { it.isNotBlank() }?.take(MAX_ARCH_LENGTH) ?: "arm64"
        }
    }
}

@Serializable
data class TelemetryBatch(
    val schemaVersion: Int = SCHEMA_VERSION,
    val installId: String,
    val sessionId: String,
    val appVersion: String,
    val buildChannel: String,
    val platform: String = PLATFORM_ANDROID,
    val arch: String,
    val locale: String,
    val timezoneOffsetMinutes: Int,
    val authState: TelemetryAuthState,
    val syncState: TelemetrySyncState,
    val clientQueueDepth: Int,
    val events: List<TelemetryEvent>
) {
    constructor(
        context: TelemetryContext,
        authState: TelemetryAuthState,
        syncState: TelemetrySyncState,
        queueDepth: Int,
        events: List<TelemetryEvent>
    ) : this(
        schemaVersion = SCHEMA_VERSION,
        installId = context.installId,
        sessionId = context.sessionId,
        appVersion = context.appVersion,
        buildChannel = context.buildChannel,
        platform = PLATFORM_ANDROID,
        arch = context.arch,
        locale = context.locale,
        timezoneOffsetMinutes = context.timezoneOffsetMinutes,
        authState = authState,
        syncState = syncState,
        clientQueueDepth = queueDepth.coerceAtMost(MAX_CLIENT_QUEUE_DEPTH),
        events = events
    )

    companion object {
        const val SCHEMA_VERSION = 1
        const val PLATFORM_ANDROID = "android"
        const val MAX_CLIENT_QUEUE_DEPTH = 1000
    }
}

val LogSubsystem.telemetrySurface: TelemetrySurface
    get() =
        when (this) {
            LogSubsystem.SYNC,
            LogSubsystem.TRANSPORT -> TelemetrySurface.SYNC

            LogSubsystem.CAPTURE -> TelemetrySurface.INBOX

            LogSubsystem.APP,
            LogSubsystem.CORE,
            LogSubsystem.AUTH,
            LogSubsystem.SECURE_STORE,
            LogSubsystem.STORAGE,
            LogSubsystem.INTERFACE -> TelemetrySurface.APP
        }
