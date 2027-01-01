package com.memrynote.app.features.notes.cover

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberSliderState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import com.memrynote.app.R
import com.memrynote.app.design.MemryDefaults
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.notes.page.NoteCoverValue
import kotlin.math.roundToInt

private const val MAX_FOCUS = 100

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun NoteCoverRepositionSheet(
    cover: NoteCoverValue,
    cancel: () -> Unit,
    save: (Double) -> Unit,
    preview: @Composable (Int) -> Unit
) {
    val slider = rememberSliderState(
        value = cover.focus.toFloat(),
        steps = MAX_FOCUS - 1,
        valueRange = 0f..MAX_FOCUS.toFloat()
    )
    val focus = slider.value.roundToInt()
    MemrySheet(
        onDismissRequest = cancel,
        title = stringResource(R.string.notes_cover_reposition),
        skipPartiallyExpanded = true,
        confirm = {
            TextButton(onClick = {
                if (focus == cover.focus) cancel() else save(focus.toDouble() / MAX_FOCUS)
            }) { Text(stringResource(R.string.notes_dialog_save)) }
        }
    ) {
        Column(Modifier.verticalScroll(rememberScrollState())) {
            preview(focus)
            Column(Modifier.padding(horizontal = Tokens.Space.screenInline)) {
                val label = stringResource(R.string.notes_cover_position)
                val value = pluralStringResource(R.plurals.notes_cover_position_value, focus, focus)
                Slider(
                    state = slider,
                    colors = MemryDefaults.sliderColors(),
                    modifier = Modifier.semantics {
                        contentDescription = label
                        stateDescription = value
                    }
                )
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(stringResource(R.string.notes_cover_top), style = Tokens.Typography.caption.style)
                    Text(stringResource(R.string.notes_cover_bottom), style = Tokens.Typography.caption.style)
                }
                TextButton(onClick = cancel) { Text(stringResource(R.string.notes_dialog_cancel)) }
            }
        }
    }
}
