package com.memrynote.app.features.settings

enum class ClockFormat(val raw: String) {
    SYSTEM("system"),
    H12("12h"),
    H24("24h");

    companion object {
        fun fromRaw(raw: String?): ClockFormat? = entries.firstOrNull { it.raw == raw }
    }
}

enum class DateFormatChoice(val raw: String) {
    SYSTEM("system"),
    US("MM/DD/YYYY"),
    EU("DD/MM/YYYY"),
    ISO("YYYY-MM-DD"),
    DOTTED("DD.MM.YYYY");

    companion object {
        fun fromRaw(raw: String?): DateFormatChoice? = entries.firstOrNull { it.raw == raw }
    }
}

enum class WeekStart(val raw: String) {
    SUNDAY("sunday"),
    MONDAY("monday");

    companion object {
        fun fromRaw(raw: String?): WeekStart? = entries.firstOrNull { it.raw == raw }
    }
}

enum class AttachmentDownload(val raw: String) {
    ALWAYS("always"),
    WIFI("wifi"),
    NEVER("never");

    companion object {
        fun fromRaw(raw: String?): AttachmentDownload? = entries.firstOrNull { it.raw == raw }
    }
}

enum class ImageFiling(val raw: String) {
    EMBED("embed"),
    LINK("link");

    companion object {
        fun fromRaw(raw: String?): ImageFiling? = entries.firstOrNull { it.raw == raw }
    }
}

enum class EditorWidth(val raw: String) {
    NORMAL("normal"),
    FULL("full");

    fun isFull(override: Boolean?): Boolean = override ?: (this == FULL)

    companion object {
        fun fromRaw(raw: String?): EditorWidth? = entries.firstOrNull { it.raw == raw }
    }
}

enum class AppFeature(val id: String) {
    HOME("home"),
    INBOX("inbox"),
    JOURNAL("journal"),
    TASKS("tasks"),
    CALENDAR("calendar");

    companion object {
        fun fromId(raw: String?): AppFeature? = entries.firstOrNull { it.id == raw }
    }
}

object SettingsFeatureGates {
    fun isShipped(feature: AppFeature): Boolean = when (feature) {
        AppFeature.INBOX,
        AppFeature.TASKS,
        AppFeature.JOURNAL,
        AppFeature.CALENDAR -> true

        AppFeature.HOME -> false
    }
}
