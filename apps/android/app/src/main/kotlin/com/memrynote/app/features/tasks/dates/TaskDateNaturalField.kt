package com.memrynote.app.features.tasks.dates

import android.text.format.DateFormat
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TaskDateReading
import com.memrynote.app.features.tasks.store.TaskWhenReading
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.dateGhost
import com.memrynote.app.features.tasks.store.dateReading
import com.memrynote.app.features.tasks.store.whenReading
import com.memrynote.core.ParsedDate

private val FIELD_ICON_SIZE = 18.dp

@Suppress("LongMethod")
@Composable
fun TaskDateNaturalField(store: TasksStore, onSelect: (ParsedDate) -> Unit, modifier: Modifier = Modifier) {
    var query by remember { mutableStateOf("") }
    val reading = store.dateReading(query)
    val ghost = store.dateGhost(query)
    val tertiaryColor = Tokens.Text.tertiary.color
    val naturalLabel = stringResource(R.string.tasks_date_natural_label)

    fun submit() {
        when (reading) {
            is TaskDateReading.Resolved -> {
                query = ""
                onSelect(reading.parsed)
            }

            TaskDateReading.Empty,
            TaskDateReading.Typing,
            TaskDateReading.NotUnderstood -> {
                if (ghost != null) {
                    query += ghost
                }
            }
        }
    }

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().heightIn(min = Tokens.Size.minimumHitArea),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = MemryIcons.search,
                contentDescription = null,
                tint = Tokens.Text.tertiary.color,
                modifier = Modifier.size(FIELD_ICON_SIZE)
            )
            Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                if (query.isEmpty()) {
                    Text(
                        text = stringResource(R.string.tasks_date_natural_placeholder),
                        style = Tokens.Typography.body.style,
                        color = Tokens.Text.tertiary.color,
                        maxLines = 1
                    )
                }
                BasicTextField(
                    value = query,
                    onValueChange = { query = it },
                    singleLine = true,
                    textStyle = Tokens.Typography.body.style.copy(color = Tokens.Text.primary.color),
                    cursorBrush = SolidColor(Tokens.Text.primary.color),
                    visualTransformation = ghostTransformation(ghost, tertiaryColor),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { submit() }),
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .semantics { contentDescription = naturalLabel }
                            .testTag("tasks.date.natural")
                )
            }
            if (ghost != null) {
                IconButton(
                    onClick = { query += ghost },
                    modifier =
                        Modifier
                            .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                            .testTag("tasks.date.acceptGhost")
                ) {
                    Icon(
                        imageVector = MemryIcons.keyboardTab,
                        contentDescription = stringResource(R.string.tasks_quick_add_accept_suggestion, query + ghost),
                        tint = Tokens.Text.secondary.color
                    )
                }
            }
        }
        DateReadingStatusRow(
            reading = reading,
            onSelect = { parsed ->
                query = ""
                onSelect(parsed)
            }
        )
    }
}

@Composable
private fun DateReadingStatusRow(reading: TaskDateReading, onSelect: (ParsedDate) -> Unit) {
    when (reading) {
        is TaskDateReading.Resolved -> {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    imageVector = MemryIcons.check,
                    contentDescription = null,
                    tint = Tokens.Task.complete.color,
                    modifier = Modifier.size(FIELD_ICON_SIZE)
                )
                Text(
                    text = reading.parsed.displayText,
                    style = Tokens.Typography.supporting.style,
                    color = Tokens.Task.complete.color,
                    modifier = Modifier.weight(1f).testTag("tasks.date.naturalResult")
                )
                TextButton(
                    onClick = { onSelect(reading.parsed) },
                    modifier =
                        Modifier
                            .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                            .testTag("tasks.date.naturalSelect")
                ) {
                    Text(
                        text = stringResource(R.string.tasks_date_natural_select),
                        style = Tokens.Typography.supporting.style,
                        color = Tokens.Task.complete.color
                    )
                }
            }
        }

        TaskDateReading.NotUnderstood -> {
            Row(
                horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.testTag("tasks.date.naturalError")
            ) {
                Icon(
                    imageVector = MemryIcons.info,
                    contentDescription = null,
                    tint = Tokens.Task.dueToday.color,
                    modifier = Modifier.size(FIELD_ICON_SIZE)
                )
                Text(
                    text = stringResource(R.string.tasks_date_natural_not_understood),
                    style = Tokens.Typography.supporting.style,
                    color = Tokens.Task.dueToday.color
                )
            }
        }

        TaskDateReading.Empty,
        TaskDateReading.Typing -> Unit
    }
}

@Suppress("LongMethod")
@Composable
fun TaskWhenNaturalField(store: TasksStore, onApply: (TaskWhenReading) -> Unit, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val locale = LocalLocale.current.platformLocale
    val is24Hour = DateFormat.is24HourFormat(context)
    var query by remember { mutableStateOf("") }
    var reading by remember { mutableStateOf<TaskWhenReading?>(null) }
    val ghost = store.dateGhost(query)
    val tertiaryColor = Tokens.Text.tertiary.color
    val naturalLabel = stringResource(R.string.tasks_date_natural_label)

    LaunchedEffect(query, is24Hour, locale) {
        reading = store.whenReading(input = query, is24Hour = is24Hour, locale = locale)
    }

    fun applyCurrent() {
        val resolved = reading ?: return
        onApply(resolved)
        query = ""
    }

    Row(
        modifier = modifier.fillMaxWidth().heightIn(min = Tokens.Size.minimumHitArea),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            imageVector = MemryIcons.sparkles,
            contentDescription = null,
            tint = Tokens.Text.tertiary.color,
            modifier = Modifier.size(FIELD_ICON_SIZE)
        )
        Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            if (query.isEmpty()) {
                Text(
                    text = stringResource(R.string.tasks_when_natural_placeholder),
                    style = Tokens.Typography.body.style,
                    color = Tokens.Text.tertiary.color,
                    maxLines = 1
                )
            }
            BasicTextField(
                value = query,
                onValueChange = { query = it },
                singleLine = true,
                textStyle = Tokens.Typography.body.style.copy(color = Tokens.Text.primary.color),
                cursorBrush = SolidColor(Tokens.Text.primary.color),
                visualTransformation = ghostTransformation(ghost, tertiaryColor),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                keyboardActions =
                    KeyboardActions(
                        onDone = {
                            if (reading != null) {
                                applyCurrent()
                            } else if (ghost != null) {
                                query += ghost
                            }
                        }
                    ),
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .semantics { contentDescription = naturalLabel }
                        .testTag("tasks.when.natural")
            )
        }
        val activeReading = reading
        when {
            ghost != null && activeReading == null -> {
                IconButton(
                    onClick = { query += ghost },
                    modifier =
                        Modifier
                            .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                            .testTag("tasks.when.acceptGhost")
                ) {
                    Icon(
                        imageVector = MemryIcons.keyboardTab,
                        contentDescription = stringResource(R.string.tasks_quick_add_accept_suggestion, query + ghost),
                        tint = Tokens.Text.secondary.color
                    )
                }
            }

            activeReading != null -> {
                TextButton(
                    onClick = ::applyCurrent,
                    modifier =
                        Modifier
                            .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                            .testTag("tasks.when.naturalResult")
                ) {
                    Text(
                        text = activeReading.display.resolve(),
                        style = Tokens.Typography.caption.style,
                        color = Tokens.Text.tint.color
                    )
                }
            }

            query.trim().isNotEmpty() -> {
                Text(
                    text = stringResource(R.string.tasks_date_natural_not_understood),
                    style = Tokens.Typography.caption.style,
                    color = Tokens.Text.tertiary.color,
                    maxLines = 2
                )
            }
        }
    }
}

private fun ghostTransformation(ghost: String?, ghostColor: androidx.compose.ui.graphics.Color): VisualTransformation {
    if (ghost.isNullOrEmpty()) return VisualTransformation.None
    return VisualTransformation { original ->
        val combined =
            buildAnnotatedString {
                append(original)
                withStyle(SpanStyle(color = ghostColor)) {
                    append(ghost)
                }
            }
        val originalLen = original.length
        TransformedText(
            text = combined,
            offsetMapping =
                object : OffsetMapping {
                    override fun originalToTransformed(offset: Int): Int = offset.coerceIn(0, originalLen)

                    override fun transformedToOriginal(offset: Int): Int = offset.coerceIn(0, originalLen)
                }
        )
    }
}
