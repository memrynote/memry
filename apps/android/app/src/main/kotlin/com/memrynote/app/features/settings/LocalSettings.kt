package com.memrynote.app.features.settings

import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryDimensionKey
import com.memrynote.app.core.telemetry.TelemetryEventName
import com.memrynote.app.core.telemetry.TelemetrySurface
import java.time.DayOfWeek
import java.time.temporal.WeekFields
import java.util.Locale
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

@Suppress("TooManyFunctions")
class LocalSettings(
    private val prefs: DevicePrefs,
    private val telemetry: Telemetry,
    private val scope: CoroutineScope,
    private val nowMs: () -> Long = { System.nanoTime() / NANOS_PER_MILLI },
    private val defaultWeekStartProvider: () -> WeekStart = { defaultWeekStartForLocale(Locale.getDefault()) }
) {
    private val trackingLock = Any()
    private val lastTracked = HashMap<String, Long>()

    private val _clockFormat = MutableStateFlow(readClockFormat())
    val clockFormat: StateFlow<ClockFormat> = _clockFormat.asStateFlow()

    private val _dateFormat = MutableStateFlow(readDateFormat())
    val dateFormat: StateFlow<DateFormatChoice> = _dateFormat.asStateFlow()

    private val _weekStart = MutableStateFlow(readWeekStart())
    val weekStart: StateFlow<WeekStart> = _weekStart.asStateFlow()

    private val _newNotesFolder = MutableStateFlow(readNewNotesFolder())
    val newNotesFolder: StateFlow<String?> = _newNotesFolder.asStateFlow()

    private val _spellCheck = MutableStateFlow(readSpellCheck())
    val spellCheck: StateFlow<Boolean> = _spellCheck.asStateFlow()

    private val _usageMetrics = MutableStateFlow(readUsageMetrics())
    val usageMetrics: StateFlow<Boolean> = _usageMetrics.asStateFlow()

    private val _attachmentDownload = MutableStateFlow(readAttachmentDownload())
    val attachmentDownload: StateFlow<AttachmentDownload> = _attachmentDownload.asStateFlow()

    private val _imageFiling = MutableStateFlow(readImageFiling())
    val imageFiling: StateFlow<ImageFiling> = _imageFiling.asStateFlow()

    private val _askEveryTime = MutableStateFlow(readAskEveryTime())
    val askEveryTime: StateFlow<Boolean> = _askEveryTime.asStateFlow()

    private val _journalShowTasks = MutableStateFlow(readJournalShowTasks())
    val journalShowTasks: StateFlow<Boolean> = _journalShowTasks.asStateFlow()

    private val _journalShowStats = MutableStateFlow(readJournalShowStats())
    val journalShowStats: StateFlow<Boolean> = _journalShowStats.asStateFlow()

    private val _journalFolder = MutableStateFlow(readJournalFolder())
    val journalFolder: StateFlow<String> = _journalFolder.asStateFlow()

    private val _journalDateFormat = MutableStateFlow(readJournalDateFormat())
    val journalDateFormat: StateFlow<String> = _journalDateFormat.asStateFlow()

    private val _perDayTemplates = MutableStateFlow(readPerDayTemplates())
    val perDayTemplates: StateFlow<Boolean> = _perDayTemplates.asStateFlow()

    private val _editorWidth = MutableStateFlow(readEditorWidth())
    val editorWidth: StateFlow<EditorWidth> = _editorWidth.asStateFlow()

    private val _journalFullWidth = MutableStateFlow(readJournalFullWidth())
    val journalFullWidth: StateFlow<Boolean?> = _journalFullWidth.asStateFlow()

    val journalIsFullWidth: Boolean
        get() = _editorWidth.value.isFull(override = _journalFullWidth.value)

    private val _widgetContent = MutableStateFlow(readWidgetContent())
    val widgetContent: StateFlow<Boolean> = _widgetContent.asStateFlow()

    private val _lastSyncedAt = MutableStateFlow(readLastSyncedAt())
    val lastSyncedAt: StateFlow<Long?> = _lastSyncedAt.asStateFlow()

    private val _enabledFeatures = MutableStateFlow(readEnabledFeatures())
    val enabledFeatures: StateFlow<Set<AppFeature>> = _enabledFeatures.asStateFlow()

    fun reload() {
        _clockFormat.value = readClockFormat()
        _dateFormat.value = readDateFormat()
        _weekStart.value = readWeekStart()
        _newNotesFolder.value = readNewNotesFolder()
        _spellCheck.value = readSpellCheck()
        _usageMetrics.value = readUsageMetrics()
        _attachmentDownload.value = readAttachmentDownload()
        _imageFiling.value = readImageFiling()
        _askEveryTime.value = readAskEveryTime()
        _journalShowTasks.value = readJournalShowTasks()
        _journalShowStats.value = readJournalShowStats()
        _journalFolder.value = readJournalFolder()
        _journalDateFormat.value = readJournalDateFormat()
        _perDayTemplates.value = readPerDayTemplates()
        _editorWidth.value = readEditorWidth()
        _journalFullWidth.value = readJournalFullWidth()
        _widgetContent.value = readWidgetContent()
        _lastSyncedAt.value = readLastSyncedAt()
        _enabledFeatures.value = readEnabledFeatures()
    }

    fun isOn(feature: AppFeature): Boolean = feature in _enabledFeatures.value

    val shippedOn: List<AppFeature>
        get() = AppFeature.entries.filter { SettingsFeatureGates.isShipped(it) && isOn(it) }

    fun set(feature: AppFeature, on: Boolean): Boolean {
        val otherShippedOn = shippedOn.filter { it != AppFeature.CALENDAR }
        if (!on && feature != AppFeature.CALENDAR && otherShippedOn == listOf(feature)) {
            return false
        }
        val next =
            if (on) {
                _enabledFeatures.value + feature
            } else {
                _enabledFeatures.value - feature
            }
        _enabledFeatures.value = next
        prefs.set(DevicePrefs.Keys.settingsFeature(feature.id), on)
        trackChanged("features.${feature.id}")
        return true
    }

    fun setClockFormat(value: ClockFormat) {
        _clockFormat.value = value
        prefs.set(DevicePrefs.Keys.settingsClockFormat, value.raw)
        trackChanged("clockFormat")
    }

    fun setDateFormat(value: DateFormatChoice) {
        _dateFormat.value = value
        prefs.set(DevicePrefs.Keys.settingsDateFormat, value.raw)
        trackChanged("dateFormat")
    }

    fun setWeekStart(value: WeekStart) {
        _weekStart.value = value
        prefs.set(DevicePrefs.Keys.settingsWeekStart, value.raw)
        trackChanged("weekStart")
    }

    fun setNewNotesFolder(value: String?) {
        _newNotesFolder.value = value
        prefs.set(DevicePrefs.Keys.settingsNewNotesFolder, value)
        trackChanged("newNotesFolder")
    }

    fun setSpellCheck(value: Boolean) {
        _spellCheck.value = value
        prefs.set(DevicePrefs.Keys.settingsSpellCheck, value)
        trackChanged("spellCheck")
    }

    fun setUsageMetrics(value: Boolean) {
        _usageMetrics.value = value
        prefs.set(DevicePrefs.Keys.settingsUsageMetrics, value)
        scope.launch { telemetry.setEnabled(value) }
    }

    fun setAttachmentDownload(value: AttachmentDownload) {
        _attachmentDownload.value = value
        prefs.set(DevicePrefs.Keys.settingsAttachmentDownload, value.raw)
        trackChanged("attachmentDownload")
    }

    fun setImageFiling(value: ImageFiling) {
        _imageFiling.value = value
        prefs.set(DevicePrefs.Keys.settingsInboxImageFiling, value.raw)
        trackChanged("inbox.imageFiling")
    }

    fun setAskEveryTime(value: Boolean) {
        _askEveryTime.value = value
        prefs.set(DevicePrefs.Keys.settingsInboxAskEveryTime, value)
        trackChanged("inbox.askEveryTime")
    }

    fun setJournalShowTasks(value: Boolean) {
        _journalShowTasks.value = value
        prefs.set(DevicePrefs.Keys.settingsJournalShowTasks, value)
        trackChanged("journal.showTasks")
    }

    fun setJournalShowStats(value: Boolean) {
        _journalShowStats.value = value
        prefs.set(DevicePrefs.Keys.settingsJournalShowStatsFooter, value)
        trackChanged("journal.showStatsFooter")
    }

    fun setJournalFolder(value: String) {
        _journalFolder.value = value
        prefs.set(DevicePrefs.Keys.settingsJournalFolder, value)
        trackChanged("journal.folder")
    }

    fun setJournalDateFormat(value: String) {
        _journalDateFormat.value = value
        prefs.set(DevicePrefs.Keys.settingsJournalDateFormat, value)
        trackChanged("journal.dateFormat")
    }

    fun setPerDayTemplates(value: Boolean) {
        _perDayTemplates.value = value
        prefs.set(DevicePrefs.Keys.settingsJournalPerDay, value)
        trackChanged("journal.perDay")
    }

    fun setEditorWidth(value: EditorWidth) {
        _editorWidth.value = value
        prefs.set(DevicePrefs.Keys.settingsEditorWidth, value.raw)
        trackChanged("editor.width")
    }

    fun setJournalFullWidth(value: Boolean?) {
        _journalFullWidth.value = value
        prefs.set(DevicePrefs.Keys.settingsJournalFullWidth, value)
    }

    fun setWidgetContent(value: Boolean) {
        _widgetContent.value = value
        prefs.set(DevicePrefs.Keys.settingsWidgetContent, value)
        trackChanged("widgets.showContent")
    }

    fun setLastSyncedAt(value: Long?) {
        _lastSyncedAt.value = value
        prefs.set(DevicePrefs.Keys.settingsLastSyncedAt, value)
    }

    fun trackChanged(setting: String) {
        val shouldTrack =
            synchronized(trackingLock) {
                val now = nowMs()
                val last = lastTracked[setting]
                if (last != null && now - last < TRACK_THROTTLE_MS) {
                    false
                } else {
                    lastTracked[setting] = now
                    true
                }
            }
        if (shouldTrack) {
            telemetry.track(
                name = TelemetryEventName.SETTING_CHANGED,
                surface = TelemetrySurface.SETTINGS,
                action = "changed",
                dimension = TelemetryDimensionKey.SETTING to setting
            )
        }
    }

    private fun readClockFormat(): ClockFormat =
        ClockFormat.fromRaw(prefs.get(DevicePrefs.Keys.settingsClockFormat)) ?: ClockFormat.SYSTEM

    private fun readDateFormat(): DateFormatChoice =
        DateFormatChoice.fromRaw(prefs.get(DevicePrefs.Keys.settingsDateFormat)) ?: DateFormatChoice.SYSTEM

    private fun readWeekStart(): WeekStart =
        WeekStart.fromRaw(prefs.get(DevicePrefs.Keys.settingsWeekStart)) ?: defaultWeekStartProvider()

    private fun readNewNotesFolder(): String? = prefs.get(DevicePrefs.Keys.settingsNewNotesFolder)

    private fun readSpellCheck(): Boolean = prefs.get(DevicePrefs.Keys.settingsSpellCheck) ?: true

    private fun readUsageMetrics(): Boolean = prefs.get(DevicePrefs.Keys.settingsUsageMetrics) ?: true

    private fun readAttachmentDownload(): AttachmentDownload =
        AttachmentDownload.fromRaw(prefs.get(DevicePrefs.Keys.settingsAttachmentDownload)) ?: AttachmentDownload.WIFI

    private fun readImageFiling(): ImageFiling =
        ImageFiling.fromRaw(prefs.get(DevicePrefs.Keys.settingsInboxImageFiling)) ?: ImageFiling.EMBED

    private fun readAskEveryTime(): Boolean = prefs.get(DevicePrefs.Keys.settingsInboxAskEveryTime) ?: true

    private fun readJournalShowTasks(): Boolean = prefs.get(DevicePrefs.Keys.settingsJournalShowTasks) ?: true

    private fun readJournalShowStats(): Boolean = prefs.get(DevicePrefs.Keys.settingsJournalShowStatsFooter) ?: false

    private fun readJournalFolder(): String =
        prefs.get(DevicePrefs.Keys.settingsJournalFolder) ?: DEFAULT_JOURNAL_FOLDER

    private fun readJournalDateFormat(): String =
        prefs.get(DevicePrefs.Keys.settingsJournalDateFormat) ?: DEFAULT_JOURNAL_DATE_FORMAT

    private fun readPerDayTemplates(): Boolean = prefs.get(DevicePrefs.Keys.settingsJournalPerDay) ?: false

    private fun readEditorWidth(): EditorWidth =
        EditorWidth.fromRaw(prefs.get(DevicePrefs.Keys.settingsEditorWidth)) ?: EditorWidth.NORMAL

    private fun readJournalFullWidth(): Boolean? = prefs.get(DevicePrefs.Keys.settingsJournalFullWidth)

    private fun readWidgetContent(): Boolean = prefs.get(DevicePrefs.Keys.settingsWidgetContent) ?: true

    private fun readLastSyncedAt(): Long? = prefs.get(DevicePrefs.Keys.settingsLastSyncedAt)

    private fun readEnabledFeatures(): Set<AppFeature> = AppFeature.entries
        .filter { feature -> prefs.get(DevicePrefs.Keys.settingsFeature(feature.id)) ?: true }
        .toSet()

    companion object {
        const val TRACK_THROTTLE_MS = 5_000L
        private const val NANOS_PER_MILLI = 1_000_000L
        const val DEFAULT_JOURNAL_FOLDER = "journal"
        const val DEFAULT_JOURNAL_DATE_FORMAT = "YYYY-MM-DD"

        fun defaultWeekStartForLocale(locale: Locale): WeekStart =
            if (WeekFields.of(locale).firstDayOfWeek == DayOfWeek.SUNDAY) {
                WeekStart.SUNDAY
            } else {
                WeekStart.MONDAY
            }
    }
}
