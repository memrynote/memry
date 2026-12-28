package com.memrynote.app.features.tasks.composer

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import com.memrynote.app.R
import com.memrynote.app.design.Tokens
import com.memrynote.core.QuickAddSpan

private const val SPAN_FILL_ALPHA = 0.12f

@Suppress("LongParameterList", "LongMethod")
@Composable
fun QuickAddField(
    value: TextFieldValue,
    onValueChange: (TextFieldValue) -> Unit,
    spans: List<QuickAddSpan>,
    ghostRemainder: String?,
    focusRequester: FocusRequester,
    onAcceptGhost: () -> Boolean,
    onSubmit: () -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier
) {
    val label = stringResource(R.string.tasks_quick_add_label)
    val dateColor = Tokens.Task.tokenDate.color
    val repeatColor = Tokens.Task.repeatMark.color
    val priorityColor = Tokens.Task.priorityHigh.color
    val projectColor = Tokens.Task.tokenProject.color
    val tagColor = Tokens.Task.tokenTag.color
    val noteColor = Tokens.Task.tokenNote.color
    val ghostColor = Tokens.Text.tertiary.color

    val showGhost =
        ghostRemainder != null &&
            ghostRemainder.isNotEmpty() &&
            value.composition == null &&
            value.selection.collapsed &&
            value.selection.end == value.text.length

    val transformation =
        remember(
            spans,
            showGhost,
            ghostRemainder,
            dateColor,
            repeatColor,
            priorityColor,
            projectColor,
            tagColor,
            noteColor,
            ghostColor
        ) {
            QuickAddVisualTransformation(
                spans = spans,
                ghost = if (showGhost) ghostRemainder else null,
                colors =
                    QuickAddSpanColors(
                        date = dateColor,
                        repeat = repeatColor,
                        priority = priorityColor,
                        project = projectColor,
                        tag = tagColor,
                        note = noteColor,
                        ghost = ghostColor
                    )
            )
        }

    Box(modifier = modifier.fillMaxWidth(), contentAlignment = Alignment.CenterStart) {
        if (value.text.isEmpty()) {
            Text(
                text = stringResource(R.string.tasks_detail_name_placeholder),
                style = Tokens.Typography.body.style,
                color = Tokens.Text.tertiary.color
            )
        }
        BasicTextField(
            value = value,
            onValueChange = { next ->
                val nlIndex = next.text.indexOf('\n')
                if (nlIndex >= 0) {
                    val cleaned = next.text.replace("\n", "")
                    val cursor = next.selection.end.coerceAtMost(cleaned.length)
                    onValueChange(
                        TextFieldValue(text = cleaned, selection = androidx.compose.ui.text.TextRange(cursor))
                    )
                    onSubmit()
                } else {
                    onValueChange(next)
                }
            },
            textStyle = Tokens.Typography.body.style.copy(color = Tokens.Text.primary.color),
            cursorBrush = SolidColor(Tokens.Text.tint.color),
            visualTransformation = transformation,
            keyboardOptions =
                KeyboardOptions(
                    capitalization = KeyboardCapitalization.Sentences,
                    imeAction = ImeAction.Done
                ),
            keyboardActions = KeyboardActions(onDone = { onSubmit() }),
            maxLines = 4,
            modifier =
                Modifier
                    .fillMaxWidth()
                    .focusRequester(focusRequester)
                    .onPreviewKeyEvent { event ->
                        if (event.type != KeyEventType.KeyDown) {
                            false
                        } else {
                            when (event.key) {
                                Key.Tab -> onAcceptGhost()

                                Key.Escape -> {
                                    onClose()
                                    true
                                }

                                else -> false
                            }
                        }
                    }
                    .semantics { contentDescription = label }
                    .testTag("tasks.addTask.title")
        )
    }
}

private data class QuickAddSpanColors(
    val date: Color,
    val repeat: Color,
    val priority: Color,
    val project: Color,
    val tag: Color,
    val note: Color,
    val ghost: Color
)

private class QuickAddVisualTransformation(
    private val spans: List<QuickAddSpan>,
    private val ghost: String?,
    private val colors: QuickAddSpanColors
) : VisualTransformation {
    override fun filter(text: AnnotatedString): TransformedText {
        val raw = text.text
        val built =
            buildAnnotatedString {
                append(raw)
                for (span in spans) {
                    val start = span.start.toInt().coerceIn(0, raw.length)
                    val end = span.end.toInt().coerceIn(start, raw.length)
                    val ink =
                        when (span.kind) {
                            "datePhrase" -> colors.date
                            "repeat" -> colors.repeat
                            "priority" -> colors.priority
                            "project" -> colors.project
                            "tag" -> colors.tag
                            "noteLink" -> colors.note
                            else -> null
                        }
                    if (end > start && ink != null) {
                        addStyle(
                            style = SpanStyle(color = ink, background = ink.copy(alpha = SPAN_FILL_ALPHA)),
                            start = start,
                            end = end
                        )
                    }
                }
                if (!ghost.isNullOrEmpty()) {
                    val ghostStart = raw.length
                    append(ghost)
                    addStyle(
                        style = SpanStyle(color = colors.ghost),
                        start = ghostStart,
                        end = ghostStart + ghost.length
                    )
                }
            }
        val realLength = raw.length
        val mapping =
            object : OffsetMapping {
                override fun originalToTransformed(offset: Int): Int = offset.coerceIn(0, realLength)

                override fun transformedToOriginal(offset: Int): Int = offset.coerceIn(0, realLength)
            }
        return TransformedText(built, mapping)
    }
}
