package com.memrynote.app.app.shell

import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.vector.ImageVector
import com.memrynote.app.R
import com.memrynote.app.app.TelemetryPage
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.features.settings.AppFeature
import kotlinx.serialization.Serializable

@Serializable
enum class VaultTab(val id: String) {
    HOME("home"),
    NOTES("notes"),
    INBOX("inbox"),
    TASKS("tasks"),
    JOURNAL("journal"),
    CALENDAR("calendar"),
    MORE("more");

    @get:StringRes
    val titleRes: Int
        get() =
            when (this) {
                HOME -> R.string.shell_tab_home
                NOTES -> R.string.shell_tab_notes
                INBOX -> R.string.shell_tab_inbox
                TASKS -> R.string.shell_tab_tasks
                JOURNAL -> R.string.shell_tab_journal
                CALENDAR -> R.string.shell_tab_calendar
                MORE -> R.string.shell_tab_more
            }

    @get:StringRes
    val pageTitleRes: Int
        get() =
            when (this) {
                MORE -> R.string.shell_settings_title

                HOME,
                NOTES,
                INBOX,
                TASKS,
                JOURNAL,
                CALENDAR -> titleRes
            }

    val icon: ImageVector
        @Composable get() =
            when (this) {
                HOME -> MemryIcons.home
                NOTES -> MemryIcons.notes
                INBOX -> MemryIcons.inbox
                TASKS -> MemryIcons.tasks
                JOURNAL -> MemryIcons.journal
                CALENDAR -> MemryIcons.calendar
                MORE -> MemryIcons.menu
            }

    val telemetryPage: TelemetryPage
        get() =
            when (this) {
                HOME -> TelemetryPage.HOME
                NOTES -> TelemetryPage.NOTES
                INBOX -> TelemetryPage.INBOX
                TASKS -> TelemetryPage.TASKS
                JOURNAL -> TelemetryPage.JOURNAL
                CALENDAR -> TelemetryPage.CALENDAR
                MORE -> TelemetryPage.MORE
            }

    fun isShown(enabledFeatures: Set<AppFeature>): Boolean = when (this) {
        HOME -> false
        NOTES, MORE -> true
        INBOX -> AppFeature.INBOX in enabledFeatures
        TASKS -> AppFeature.TASKS in enabledFeatures
        JOURNAL -> AppFeature.JOURNAL in enabledFeatures
        CALENDAR -> AppFeature.CALENDAR in enabledFeatures
    }

    companion object {
        val SHELL_PAGES: List<VaultTab> = listOf(NOTES, TASKS, JOURNAL, INBOX, CALENDAR, MORE)

        fun fromId(id: String?): VaultTab? = entries.firstOrNull { it.id == id }
    }
}
