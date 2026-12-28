package com.memrynote.app.features.notes.reminders

import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryEventName
import com.memrynote.app.core.telemetry.TelemetrySurface
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.app.features.notes.NotesWriting
import com.memrynote.app.features.reminders.ReminderPresets
import com.memrynote.app.features.reminders.ReminderScheduler
import com.memrynote.core.ReminderSummary
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

object NoteInstants {
    fun label(text: String, zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault()): String {
        val instant = ReminderPresets.instant(text) ?: return text
        val formatter =
            DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT)
                .withLocale(locale)
        return formatter.format(instant.atZone(zone))
    }
}

@Suppress("LongParameterList")
class NoteRemindersStore(
    val noteId: String,
    private val reader: NotesReading,
    private val writer: NotesWriting?,
    val scheduler: ReminderScheduler?,
    private val telemetry: Telemetry?,
    private val requestSync: () -> Unit,
    private val mapping: () -> ErrorMapping,
    val scope: CoroutineScope,
    private val storageLog: Log = Log.storage
) {
    private val _reminders = MutableStateFlow<List<ReminderSummary>>(emptyList())
    val reminders: StateFlow<List<ReminderSummary>> = _reminders.asStateFlow()

    private val _live = MutableStateFlow<List<ReminderSummary>>(emptyList())
    val live: StateFlow<List<ReminderSummary>> = _live.asStateFlow()

    private val _failure = MutableStateFlow<UserFacingError?>(null)
    val failure: StateFlow<UserFacingError?> = _failure.asStateFlow()

    private val _adding = MutableStateFlow(false)
    val adding: StateFlow<Boolean> = _adding.asStateFlow()

    val canWrite: Boolean
        get() = writer != null

    fun openAdd() {
        if (!canWrite) return
        _adding.value = true
    }

    fun closeAdd() {
        _adding.value = false
    }

    fun clearFailure() {
        _failure.value = null
    }

    fun launchAction(block: suspend NoteRemindersStore.() -> Unit): Job = scope.launch { block() }

    @Suppress("TooGenericExceptionCaught")
    suspend fun load() {
        try {
            val loaded = reader.reminders(noteId)
            _reminders.value = loaded
            _live.value = loaded.filter { it.status != STATUS_DISMISSED }
            _failure.value = null
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Throwable) {
            val mapped = mapping().userFacing(error)
            storageLog.error("this note's reminders could not be read", LogDetail.Code(mapped.code))
            _failure.value = mapped
        }
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun add(at: Instant): String? {
        val activeWriter = writer ?: return null
        return try {
            val id =
                activeWriter.addReminder(
                    noteId = noteId,
                    remindAt = ReminderPresets.iso(at),
                    title = null
                )
            telemetry?.track(
                name = TelemetryEventName.REMINDER_CREATED,
                surface = TelemetrySurface.NOTES,
                action = "created",
                source = "custom"
            )
            requestSync()
            load()
            scheduler?.requestPermissionIfNeeded()
            scheduler?.scheduleRefill()
            id
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Throwable) {
            val mapped = mapping().userFacing(error)
            storageLog.error("this note's reminder could not be saved", LogDetail.Code(mapped.code))
            _failure.value = mapped
            null
        }
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun dismiss(id: String): Boolean {
        val activeWriter = writer ?: return false
        return try {
            activeWriter.dismissReminder(id)
            scheduler?.forget(id)
            requestSync()
            load()
            scheduler?.scheduleRefill()
            true
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Throwable) {
            val mapped = mapping().userFacing(error)
            storageLog.error("this note's reminder could not be dismissed", LogDetail.Code(mapped.code))
            _failure.value = mapped
            false
        }
    }

    companion object {
        private const val STATUS_DISMISSED = "dismissed"
    }
}
