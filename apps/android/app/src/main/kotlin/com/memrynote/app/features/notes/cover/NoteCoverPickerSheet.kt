package com.memrynote.app.features.notes.cover

import android.net.Uri
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.notes.page.CoverWashFill
import com.memrynote.app.features.notes.page.NoteCoverValue
import com.memrynote.app.features.notes.page.NoteCoverWash

private const val COLUMNS = 4
private const val ASPECT = 1.4f

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList")
@Composable
internal fun NoteCoverPickerSheet(
    current: NoteCoverValue?,
    uploader: NoteCoverUploader?,
    preparing: Boolean,
    unreadable: Boolean,
    onPicked: (Uri?) -> Unit,
    apply: (String?) -> Unit,
    cancel: () -> Unit
) {
    val busy = uploader?.busy?.collectAsStateWithLifecycle()?.value == true || preparing
    MemrySheet(
        onDismissRequest = { if (!busy) cancel() },
        title = stringResource(R.string.notes_cover_title),
        skipPartiallyExpanded = true,
        confirm = {
            TextButton(onClick = cancel, enabled = !busy) { Text(stringResource(R.string.notes_dialog_cancel)) }
        }
    ) {
        Column(
            Modifier.verticalScroll(rememberScrollState()).padding(Tokens.Space.screenInline),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
        ) {
            if (uploader != null) PictureSources(uploader, busy, unreadable, onPicked)
            Text(stringResource(R.string.notes_cover_washes), style = Tokens.Typography.body.style)
            WashGrid(current?.ref, !busy, apply)
            if (current != null) {
                TextButton(onClick = { apply(null) }, enabled = !busy) {
                    Text(stringResource(R.string.notes_cover_remove), color = Tokens.Interaction.destructive.color)
                }
            }
        }
    }
}

@Composable
private fun PictureSources(uploader: NoteCoverUploader, busy: Boolean, unreadable: Boolean, onPicked: (Uri?) -> Unit) {
    val photos = uploader.rememberPhotoLauncher(onPicked)
    val files = uploader.rememberFileLauncher(onPicked)
    val failure = uploader.failure.collectAsStateWithLifecycle().value
    TextButton(onClick = photos, enabled = !busy) { Text(stringResource(R.string.notes_cover_photos)) }
    TextButton(onClick = files, enabled = !busy) { Text(stringResource(R.string.notes_cover_files)) }
    when {
        busy -> Text(stringResource(R.string.notes_cover_uploading))

        unreadable -> Text(
            stringResource(R.string.notes_cover_unreadable),
            color = Tokens.Interaction.destructive.color
        )

        failure != null -> Text(failure.title, color = Tokens.Interaction.destructive.color)
    }
}

@Composable
private fun WashGrid(current: String?, enabled: Boolean, apply: (String) -> Unit) {
    val shape = RoundedCornerShape(Tokens.Radius.control)
    for (row in NoteCoverWash.entries.chunked(COLUMNS)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small)) {
            for (wash in row) {
                val selected = current == wash.ref
                val label = stringResource(R.string.notes_cover_wash, stringResource(wash.nameRes))
                Box(
                    Modifier.weight(1f)
                        .heightIn(min = Tokens.Size.minimumHitArea)
                        .aspectRatio(ASPECT)
                        .clip(shape)
                        .then(if (selected) Modifier.border(2.dp, Tokens.Line.focus.color, shape) else Modifier)
                        .semantics { contentDescription = label }
                        .selectable(selected, enabled, Role.RadioButton) { apply(wash.ref) }
                ) { CoverWashFill(wash) }
            }
        }
    }
}
