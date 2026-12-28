package com.memrynote.app.core

import java.util.Locale

data class AppLanguage(
    val syncedCode: String,
    val bcp47Tag: String,
    val resourceQualifier: String?,
    val nativeName: String
)

object AppLocales {
    const val FALLBACK_CODE = "en"

    val all: List<AppLanguage> =
        listOf(
            AppLanguage("ar", "ar", "ar", "العربية"),
            AppLanguage("cs", "cs", "cs", "Čeština"),
            AppLanguage("da", "da", "da", "Dansk"),
            AppLanguage("de", "de", "de", "Deutsch"),
            AppLanguage("el", "el", "el", "Ελληνικά"),
            AppLanguage("en", "en", null, "English"),
            AppLanguage("es", "es", "es", "Español"),
            AppLanguage("fi", "fi", "fi", "Suomi"),
            AppLanguage("fil", "fil", "b+fil", "Filipino"),
            AppLanguage("fr", "fr", "fr", "Français"),
            AppLanguage("he", "he", "iw", "עברית"),
            AppLanguage("hr", "hr", "hr", "Hrvatski"),
            AppLanguage("hu", "hu", "hu", "Magyar"),
            AppLanguage("id", "id", "in", "Bahasa Indonesia"),
            AppLanguage("it", "it", "it", "Italiano"),
            AppLanguage("ja", "ja", "ja", "日本語"),
            AppLanguage("ko", "ko", "ko", "한국어"),
            AppLanguage("ms", "ms", "ms", "Bahasa Melayu"),
            AppLanguage("nl", "nl", "nl", "Nederlands"),
            AppLanguage("no", "nb", "nb", "Norsk"),
            AppLanguage("pl", "pl", "pl", "Polski"),
            AppLanguage("pt", "pt", "pt", "Português"),
            AppLanguage("ro", "ro", "ro", "Română"),
            AppLanguage("ru", "ru", "ru", "Русский"),
            AppLanguage("sk", "sk", "sk", "Slovenčina"),
            AppLanguage("sv", "sv", "sv", "Svenska"),
            AppLanguage("th", "th", "th", "ไทย"),
            AppLanguage("tr", "tr", "tr", "Türkçe"),
            AppLanguage("uk", "uk", "uk", "Українська"),
            AppLanguage("vi", "vi", "vi", "Tiếng Việt"),
            AppLanguage("zh-CN", "zh-Hans", "b+zh+Hans", "简体中文"),
            AppLanguage("zh-TW", "zh-Hant", "b+zh+Hant", "繁體中文")
        )

    private val bySyncedCode: Map<String, AppLanguage> = all.associateBy { it.syncedCode }

    val supportedCodes: List<String> = all.map { it.syncedCode }

    fun find(syncedCode: String?): AppLanguage? = syncedCode?.let(bySyncedCode::get)

    fun resolveOrFallback(syncedCode: String?): AppLanguage = find(syncedCode) ?: bySyncedCode.getValue(FALLBACK_CODE)

    fun localeFor(syncedCode: String?): Locale = Locale.forLanguageTag(resolveOrFallback(syncedCode).bcp47Tag)
}
