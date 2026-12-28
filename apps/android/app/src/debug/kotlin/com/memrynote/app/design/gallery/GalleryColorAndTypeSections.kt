package com.memrynote.app.design.gallery

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.memrynote.app.design.AdaptiveColor
import com.memrynote.app.design.LocalMemryDark
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.blockSurface
import java.util.Locale

private val SWATCH_SIZE = 32.dp

@Composable
internal fun GalleryScrollColumn(
    title: String,
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit
) {
    Column(
        modifier =
            modifier
                .fillMaxSize()
                .background(Tokens.Canvas.background.color)
                .verticalScroll(rememberScrollState())
                .windowInsetsPadding(WindowInsets.safeDrawing)
                .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.inset),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.inset)
    ) {
        Text(
            text = title,
            style = Tokens.Typography.screenTitle.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.semantics { heading() }
        )
        content()
    }
}

@Composable
internal fun GalleryColorsSection() {
    val dark = LocalMemryDark.current
    val coreEntries = coreColorEntries(Tokens.Text.tint, Tokens.Tint.base, Tokens.Tint.foreground)

    GalleryScrollColumn(title = "Colors") {
        ColorGroup("Canvas, Text, Line, Interaction, Tint", coreEntries, dark)
        ColorGroup("Content Inks & Fills", contentColorEntries(), dark)
        ColorGroup("Task & Inbox", taskAndInboxEntries(), dark)
        ColorGroup("Calendar & Journal", calendarAndJournalEntries(), dark)
        ColorGroup("Code & Palette", codeAndPaletteEntries(), dark)
    }
}

private fun coreColorEntries(
    textTint: AdaptiveColor,
    tintBase: AdaptiveColor,
    tintForeground: AdaptiveColor
): List<Pair<String, AdaptiveColor>> = listOf(
    "Canvas.background" to Tokens.Canvas.background,
    "Canvas.surface" to Tokens.Canvas.surface,
    "Canvas.surfaceActive" to Tokens.Canvas.surfaceActive,
    "Text.primary" to Tokens.Text.primary,
    "Text.secondary" to Tokens.Text.secondary,
    "Text.tertiary" to Tokens.Text.tertiary,
    "Text.tint" to textTint,
    "Line.border" to Tokens.Line.border,
    "Line.focus" to Tokens.Line.focus,
    "Interaction.destructive" to Tokens.Interaction.destructive,
    "Interaction.actionFill" to Tokens.Interaction.actionFill,
    "Interaction.actionForeground" to Tokens.Interaction.actionForeground,
    "Tint.base" to tintBase,
    "Tint.foreground" to tintForeground
)

private fun contentColorEntries(): List<Pair<String, AdaptiveColor>> = Tokens.Content.names.flatMap { name ->
    listOfNotNull(
        Tokens.Content.ink(name)?.let { "Content.ink.$name" to it },
        Tokens.Content.fill(name)?.let { "Content.fill.$name" to it }
    )
}

private fun taskAndInboxEntries(): List<Pair<String, AdaptiveColor>> = listOf(
    "Task.priorityUrgent" to Tokens.Task.priorityUrgent,
    "Task.priorityHigh" to Tokens.Task.priorityHigh,
    "Task.priorityMedium" to Tokens.Task.priorityMedium,
    "Task.priorityLow" to Tokens.Task.priorityLow,
    "Task.dueOverdue" to Tokens.Task.dueOverdue,
    "Task.dueToday" to Tokens.Task.dueToday,
    "Task.dueTomorrow" to Tokens.Task.dueTomorrow,
    "Task.dueUpcoming" to Tokens.Task.dueUpcoming,
    "Task.complete" to Tokens.Task.complete,
    "Task.progress" to Tokens.Task.progress,
    "Inbox.social" to Tokens.Inbox.social,
    "Inbox.video" to Tokens.Inbox.video,
    "Inbox.clip" to Tokens.Inbox.clip
)

private fun calendarAndJournalEntries(): List<Pair<String, AdaptiveColor>> = listOf(
    "Calendar.indigo.meta" to Tokens.Calendar.indigo.meta,
    "Calendar.violet.meta" to Tokens.Calendar.violet.meta,
    "Calendar.green.meta" to Tokens.Calendar.green.meta,
    "Calendar.cyan.meta" to Tokens.Calendar.cyan.meta,
    "Calendar.amber.meta" to Tokens.Calendar.amber.meta,
    "Calendar.pink.meta" to Tokens.Calendar.pink.meta,
    "Journal.activity1" to Tokens.Journal.activity1,
    "Journal.activity4" to Tokens.Journal.activity4,
    "Journal.fogMorning" to Tokens.Journal.fogMorning,
    "Journal.fogEvening" to Tokens.Journal.fogEvening
)

private fun codeAndPaletteEntries(): List<Pair<String, AdaptiveColor>> = listOf(
    "Code.keyword" to Tokens.Code.keyword,
    "Code.function" to Tokens.Code.function,
    "Code.string" to Tokens.Code.string,
    "Code.constant" to Tokens.Code.constant,
    "Code.variable" to Tokens.Code.variable,
    "Code.comment" to Tokens.Code.comment,
    "Code.plain" to Tokens.Code.plain
) +
    Tokens.Palette.names.mapNotNull { name ->
        Tokens.Palette.hex(name)?.let { hex ->
            "Palette.$name" to AdaptiveColor(light = hex, dark = hex)
        }
    }

@Composable
private fun ColorGroup(title: String, entries: List<Pair<String, AdaptiveColor>>, dark: Boolean) {
    val bgRgb = if (dark) Tokens.Canvas.background.dark else Tokens.Canvas.background.light
    val surfaceRgb = if (dark) Tokens.Canvas.surface.dark else Tokens.Canvas.surface.light
    val activeRgb = if (dark) Tokens.Canvas.surfaceActive.dark else Tokens.Canvas.surfaceActive.light

    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)) {
        Text(
            text = title,
            style = Tokens.Typography.heading.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.semantics { heading() }
        )
        for ((name, token) in entries) {
            val rgb = if (dark) token.dark else token.light
            val cBg = AdaptiveColor.contrast(rgb, bgRgb)
            val cSurf = AdaptiveColor.contrast(rgb, surfaceRgb)
            val cActive = AdaptiveColor.contrast(rgb, activeRgb)
            ColorSwatchRow(name = name, token = token, rgb = rgb, contrasts = Triple(cBg, cSurf, cActive))
        }
    }
}

@Composable
private fun ColorSwatchRow(name: String, token: AdaptiveColor, rgb: Long, contrasts: Triple<Double, Double, Double>) {
    Row(
        modifier = Modifier.fillMaxWidth().blockSurface().padding(Tokens.Space.medium),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.medium),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            modifier =
                Modifier
                    .size(SWATCH_SIZE)
                    .background(token.color, shape = RoundedCornerShape(Tokens.Radius.control))
                    .border(
                        width = Tokens.Size.hairline,
                        color = Tokens.Line.border.color,
                        shape = RoundedCornerShape(Tokens.Radius.control)
                    )
        )
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = name,
                style = Tokens.Typography.label.style,
                color = Tokens.Text.primary.color
            )
            Text(
                text =
                    String.format(
                        Locale.US,
                        "#%06X  bg %.2f  surf %.2f  act %.2f",
                        rgb,
                        contrasts.first,
                        contrasts.second,
                        contrasts.third
                    ),
                style = Tokens.Typography.technicalCaption.style,
                color = Tokens.Text.secondary.color
            )
        }
    }
}
