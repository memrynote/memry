package com.memrynote.app.design.gallery

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import com.memrynote.app.design.ReadingPane
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.TypeRole
import com.memrynote.app.design.blockSurface
import com.memrynote.app.design.measuredColumn
import com.memrynote.app.design.paneBreakout
import com.memrynote.app.design.readingColumn

@Composable
internal fun GalleryTypeSection() {
    GalleryScrollColumn(title = "Typography") {
        Text(
            text = "Ramp",
            style = Tokens.Typography.heading.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.semantics { heading() }
        )
        for (step in TypeRole.Ramp.entries) {
            Text(
                text = "${step.name} (${step.size.value.toInt()}/${step.lineHeight.value.toInt()})",
                style = TypeRole(step).style,
                color = Tokens.Text.primary.color
            )
        }
        Text(
            text = "Named Roles",
            style = Tokens.Typography.heading.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.semantics { heading() }
        )
        for ((name, role) in namedTypeRoles()) {
            Text(text = name, style = role.style, color = Tokens.Text.primary.color)
        }
        Text(
            text = "Body Headings",
            style = Tokens.Typography.heading.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.semantics { heading() }
        )
        for (level in 1..Tokens.Typography.bodyHeadings.size) {
            Text(
                text = "Heading level $level",
                style = Tokens.Typography.bodyHeading(level).style,
                color = Tokens.Text.primary.color
            )
        }
    }
}

private fun namedTypeRoles(): List<Pair<String, TypeRole>> = listOf(
    "screenTitle" to Tokens.Typography.screenTitle,
    "sectionTitle" to Tokens.Typography.sectionTitle,
    "heading" to Tokens.Typography.heading,
    "body" to Tokens.Typography.body,
    "supporting" to Tokens.Typography.supporting,
    "label" to Tokens.Typography.label,
    "caption" to Tokens.Typography.caption,
    "editorial (Serif)" to Tokens.Typography.editorial,
    "welcomeHeadline (Serif)" to Tokens.Typography.welcomeHeadline,
    "recoveryMaterial (Mono)" to Tokens.Typography.recoveryMaterial,
    "technicalCaption (Mono)" to Tokens.Typography.technicalCaption
)

@Composable
internal fun GalleryMeasureSection() {
    Column(
        modifier =
            Modifier
                .fillMaxSize()
                .background(Tokens.Canvas.background.color)
                .verticalScroll(rememberScrollState())
                .windowInsetsPadding(WindowInsets.safeDrawing)
                .padding(vertical = Tokens.Space.inset),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.section)
    ) {
        GalleryReadingMeasureBlock()
        GalleryFormMeasureBlock()
    }
}

@Composable
private fun GalleryReadingMeasureBlock() {
    ReadingPane(modifier = Modifier.testTag("gallery.measure.pane")) {
        Column(
            modifier =
                Modifier
                    .padding(horizontal = Tokens.Space.screenInline)
                    .readingColumn()
                    .testTag("gallery.measure.readingColumn"),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.inset)
        ) {
            Text(
                text = "Reading Measure (720 dp cap)",
                style = Tokens.Typography.screenTitle.style,
                color = Tokens.Text.primary.color,
                modifier = Modifier.semantics { heading() }
            )
            Text(
                text =
                    "Reading and composing surfaces stop at 720 dp and sit centred in " +
                        "the pane at every width, including phone landscape.",
                style = Tokens.Typography.body.style,
                color = Tokens.Text.secondary.color
            )
            Box(modifier = Modifier.fillMaxWidth().blockSurface().padding(Tokens.Space.inset)) {
                Text(
                    text = "Standard block inside the 720 dp reading column.",
                    style = Tokens.Typography.supporting.style,
                    color = Tokens.Text.primary.color
                )
            }
            Box(
                modifier =
                    Modifier
                        .paneBreakout()
                        .blockSurface()
                        .border(
                            width = Tokens.Size.hairline,
                            color = Tokens.Line.focus.color,
                            shape = RoundedCornerShape(Tokens.Radius.card)
                        )
                        .padding(Tokens.Space.inset)
                        .testTag("gallery.measure.breakout")
            ) {
                Text(
                    text = "Pane breakout block: spans the full pane minus inline gutters.",
                    style = Tokens.Typography.label.style,
                    color = Tokens.Text.primary.color
                )
            }
        }
    }
}

@Composable
private fun GalleryFormMeasureBlock() {
    Column(
        modifier =
            Modifier
                .padding(horizontal = Tokens.Space.screenInline)
                .measuredColumn(Tokens.Size.form)
                .blockSurface()
                .padding(Tokens.Space.inset)
                .testTag("gallery.measure.formColumn"),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Text(
            text = "Form Measure (560 dp cap)",
            style = Tokens.Typography.heading.style,
            color = Tokens.Text.primary.color
        )
        Text(
            text = "Sign-in, onboarding, and notice screens sit centred in a 560 dp column.",
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color
        )
    }
}
