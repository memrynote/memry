package com.memrynote.app.device

import android.content.Context
import android.content.res.Configuration
import android.os.LocaleList
import android.view.View
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.app.R
import com.memrynote.app.core.AndroidErrorStrings
import com.memrynote.app.core.AppLocales
import com.memrynote.app.core.RateLimitWait
import com.memrynote.app.design.AccentColor
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class LocalizationDeviceTest {
    private val baseContext: Context
        get() = InstrumentationRegistry.getInstrumentation().targetContext

    private fun localizedContext(tag: String): Context {
        val locale = Locale.forLanguageTag(tag)
        val config = Configuration(baseContext.resources.configuration)
        config.setLocales(LocaleList(locale))
        return baseContext.createConfigurationContext(config)
    }

    @Test
    fun everyPickerLanguageResolvesTranslatedCopyAndFormatsPluralsAndPlaceholders() {
        val enCtx = localizedContext("en")
        val enWelcome = enCtx.getString(R.string.onboarding_welcome_title)
        val enNotes = enCtx.getString(R.string.shell_tab_notes)
        val enOffline = enCtx.getString(R.string.error_transport_offline_title)

        val quantities = listOf(0, 1, 2, 3, 5, 11, 21, 100)

        for (lang in AppLocales.all) {
            val ctx = localizedContext(lang.bcp47Tag)
            val welcome = ctx.getString(R.string.onboarding_welcome_title)
            val notes = ctx.getString(R.string.shell_tab_notes)
            val offline = ctx.getString(R.string.error_transport_offline_title)

            assertTrue("${lang.syncedCode} welcome blank", welcome.isNotBlank())
            if (lang.syncedCode != AppLocales.FALLBACK_CODE) {
                assertNotEquals("${lang.syncedCode} welcome fell back to English", enWelcome, welcome)
                assertNotEquals("${lang.syncedCode} offline fell back to English", enOffline, offline)
                assertTrue("${lang.syncedCode} notes blank", notes.isNotBlank())
            } else {
                assertEquals(enNotes, notes)
            }

            assertFormattedStrings(ctx, lang.syncedCode)
            assertPlurals(ctx, lang.syncedCode, quantities)
        }
    }

    @Test
    fun mapsNorwegianChineseHebrewIndonesianAndFallbackLocalesCleanly() {
        val enWelcome = localizedContext("en").getString(R.string.onboarding_welcome_title)

        val nbWelcome = localizedContext("nb-NO").getString(R.string.onboarding_welcome_title)
        val mappedNoWelcome =
            localizedContext(AppLocales.localeFor("no").toLanguageTag()).getString(R.string.onboarding_welcome_title)
        assertNotEquals(enWelcome, nbWelcome)
        assertEquals(nbWelcome, mappedNoWelcome)

        val zhHans = localizedContext("zh-Hans").getString(R.string.onboarding_welcome_title)
        val zhCn = localizedContext("zh-CN").getString(R.string.onboarding_welcome_title)
        val mappedZhCn =
            localizedContext(AppLocales.localeFor("zh-CN").toLanguageTag()).getString(R.string.onboarding_welcome_title)
        val zhHant = localizedContext("zh-Hant").getString(R.string.onboarding_welcome_title)
        val zhTw = localizedContext("zh-TW").getString(R.string.onboarding_welcome_title)
        val mappedZhTw =
            localizedContext(AppLocales.localeFor("zh-TW").toLanguageTag()).getString(R.string.onboarding_welcome_title)
        assertNotEquals(enWelcome, zhHans)
        assertNotEquals(enWelcome, zhHant)
        assertEquals(zhHans, zhCn)
        assertEquals(zhHans, mappedZhCn)
        assertEquals(zhHant, zhTw)
        assertEquals(zhHant, mappedZhTw)
        assertNotEquals("zh-CN and zh-TW must differ", zhHans, zhHant)

        val heWelcome = localizedContext("he-IL").getString(R.string.onboarding_welcome_title)
        val iwWelcome = localizedContext("iw-IL").getString(R.string.onboarding_welcome_title)
        assertNotEquals(enWelcome, heWelcome)
        assertEquals(heWelcome, iwWelcome)

        val idWelcome = localizedContext("id-ID").getString(R.string.onboarding_welcome_title)
        val inWelcome = localizedContext("in-ID").getString(R.string.onboarding_welcome_title)
        assertNotEquals(enWelcome, idWelcome)
        assertEquals(idWelcome, inWelcome)

        val filWelcome = localizedContext("fil-PH").getString(R.string.onboarding_welcome_title)
        assertNotEquals(enWelcome, filWelcome)

        val fallbackWelcome = localizedContext("xx-ZZ").getString(R.string.onboarding_welcome_title)
        assertEquals(enWelcome, fallbackWelcome)
    }

    @Test
    fun rtlDirectionAppliesToArabicAndHebrewAndLtrToLatinAndCjk() {
        for (rtlTag in listOf("ar", "he")) {
            val dir = localizedContext(rtlTag).resources.configuration.layoutDirection
            assertEquals("$rtlTag must be RTL", View.LAYOUT_DIRECTION_RTL, dir)
        }
        for (ltrTag in listOf("en", "tr", "zh-Hans", "zh-Hant")) {
            val dir = localizedContext(ltrTag).resources.configuration.layoutDirection
            assertEquals("$ltrTag must be LTR", View.LAYOUT_DIRECTION_LTR, dir)
        }
    }

    @Test
    fun rateLimitPluralsAndPersistedDatesStayConsistentAcrossRepresentativeLocales() {
        val original = Locale.getDefault()
        val representativeTags = listOf("en", "tr", "ar", "he", "zh-Hans", "zh-Hant")
        try {
            for (tag in representativeTags) {
                val ctx = localizedContext(tag)
                Locale.setDefault(Locale.forLanguageTag(tag))
                val strings = AndroidErrorStrings(ctx)

                assertTrue(RateLimitWait(60UL).guidance(strings).isNotBlank())
                assertTrue(RateLimitWait(180UL).guidance(strings).isNotBlank())
                assertTrue(RateLimitWait(3600UL).guidance(strings).isNotBlank())
                assertTrue(RateLimitWait(7200UL).guidance(strings).isNotBlank())

                val iso = LocalDate.of(2026, 12, 27).format(DateTimeFormatter.ISO_LOCAL_DATE)
                assertEquals("ISO date under $tag", "2026-12-27", iso)
                assertEquals("hex under $tag", "#f97316", AccentColor.normalized("F97316"))
            }
        } finally {
            Locale.setDefault(original)
        }
    }

    private fun assertFormattedStrings(ctx: Context, code: String) {
        val formatted =
            listOf(
                ctx.getString(R.string.auth_step_awaiting_otp_detail, "user@example.com"),
                ctx.getString(R.string.auth_step_provider_title, "Google"),
                ctx.getString(R.string.design_emoji_no_results, "star"),
                ctx.getString(R.string.onboarding_choice_card_with_badge, "Start", "FREE"),
                ctx.getString(R.string.shell_page_limitation_detail, "Calendar"),
                ctx.getString(R.string.shell_link_missing_page_off_title, "Journal"),
                ctx.getString(R.string.sync_strip_notes_of, "12", "40"),
                ctx.getString(R.string.sync_progress_percent, 42),
                ctx.getString(R.string.unlock_setup_intro_plan_title, "Pro"),
                ctx.getString(R.string.unlock_phrase_counter, 3, 24),
                ctx.getString(R.string.unlock_phrase_word_unknown_a11y, 2, "blorp"),
                ctx.getString(
                    R.string.vaults_local_prompt_detail_named_plan,
                    "Android phone",
                    "Plus",
                    ctx.resources.getQuantityString(R.plurals.vaults_count, 1, 1),
                    "Work"
                ),
                ctx.getString(
                    R.string.vaults_local_card_detail,
                    "Plus",
                    ctx.resources.getQuantityString(R.plurals.vaults_count, 2, 2)
                )
            )
        for (line in formatted) {
            assertTrue("$code formatted string blank", line.isNotBlank())
        }
    }

    private fun assertPlurals(ctx: Context, code: String, quantities: List<Int>) {
        val pluralIds =
            listOf(
                R.plurals.error_rate_limit_minutes,
                R.plurals.error_rate_limit_hours,
                R.plurals.unlock_sas_expires_minutes,
                R.plurals.vaults_count
            )
        for (id in pluralIds) {
            for (q in quantities) {
                val rendered = ctx.resources.getQuantityString(id, q, q)
                assertTrue("$code plural $id($q) blank", rendered.isNotBlank())
            }
        }
    }
}
