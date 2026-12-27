package com.memrynote.app.design.gallery

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import com.memrynote.app.design.AccentColor
import com.memrynote.app.design.Appearance
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.design.ThemeChoice
import com.memrynote.app.design.Tokens
import java.util.Locale

enum class GallerySection(val key: String) {
    COLORS("colors"),
    TYPE("type"),
    ACTIONS("actions"),
    FIELDS("fields"),
    CHOICE("choice"),
    ERRORS("errors"),
    NOTICE("notice"),
    SHEETS("sheets"),
    EMOJI("emoji"),
    HEADER("header"),
    SNACKBAR("snackbar"),
    ICONS("icons"),
    CONTROLS("controls"),
    MEASURE("measure");

    companion object {
        fun fromKey(value: String?): GallerySection =
            entries.firstOrNull { it.key == value?.lowercase(Locale.ROOT) } ?: COLORS
    }
}

class DesignGalleryActivity : ComponentActivity() {
    private var section by mutableStateOf(GallerySection.COLORS)
    private var appearance by mutableStateOf(Appearance())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        applyIntent(intent)
        setContent {
            MemryTheme(appearance = appearance) {
                Box(
                    modifier =
                        Modifier
                            .fillMaxSize()
                            .background(Tokens.Canvas.background.color)
                            .semantics { testTagsAsResourceId = true }
                ) {
                    GalleryScreen(section = section)
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        applyIntent(intent)
    }

    private fun applyIntent(intent: Intent) {
        section = GallerySection.fromKey(intent.getStringExtra(EXTRA_SECTION))
        val theme =
            when (intent.getStringExtra(EXTRA_THEME)?.lowercase(Locale.ROOT)) {
                "light" -> ThemeChoice.LIGHT
                "white" -> ThemeChoice.WHITE
                "dark" -> ThemeChoice.DARK
                else -> ThemeChoice.SYSTEM
            }
        val accentHex =
            intent.getStringExtra(EXTRA_ACCENT)?.let(AccentColor::normalized)
                ?: AccentColor.DEFAULT_HEX
        appearance = Appearance(theme = theme, accentHex = accentHex)
    }

    companion object {
        const val EXTRA_SECTION = "memry.gallery.section"
        const val EXTRA_THEME = "memry.gallery.theme"
        const val EXTRA_ACCENT = "memry.gallery.accent"
    }
}

private val sectionRenderers: Map<GallerySection, @Composable () -> Unit> =
    mapOf(
        GallerySection.COLORS to { GalleryColorsSection() },
        GallerySection.TYPE to { GalleryTypeSection() },
        GallerySection.ACTIONS to { GalleryActionsSection() },
        GallerySection.FIELDS to { GalleryFieldsSection() },
        GallerySection.CHOICE to { GalleryChoiceSection() },
        GallerySection.ERRORS to { GalleryErrorsSection() },
        GallerySection.NOTICE to { GalleryNoticeSection() },
        GallerySection.SHEETS to { GallerySheetsSection() },
        GallerySection.EMOJI to { GalleryEmojiSection() },
        GallerySection.HEADER to { GalleryHeaderSection() },
        GallerySection.SNACKBAR to { GallerySnackbarSection() },
        GallerySection.ICONS to { GalleryIconsSection() },
        GallerySection.CONTROLS to { GalleryControlsSection() },
        GallerySection.MEASURE to { GalleryMeasureSection() }
    )

@Composable
fun GalleryScreen(section: GallerySection) {
    Box(
        modifier =
            Modifier
                .fillMaxSize()
                .testTag("gallery.section.${section.key}")
    ) {
        sectionRenderers[section]?.invoke()
    }
}
