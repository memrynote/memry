package com.memrynote.app.features.notes.extras

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import com.memrynote.app.R
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.StoredIcon
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.notes.NotesBrowseStore
import com.memrynote.app.features.notes.createNoteFromTemplate
import com.memrynote.core.TemplateSummary
import kotlinx.coroutines.CancellationException

@Composable
fun rememberFromTemplate(store: NotesBrowseStore, folder: String?, open: (String) -> Unit): (() -> Unit)? {
    if (store.writer == null) return null
    var showing by rememberSaveable(folder) { mutableStateOf(false) }
    if (showing) {
        TemplatePicker(store, close = { showing = false }) { id, title ->
            showing = false
            store.launchAction { createNoteFromTemplate(id, title, folder)?.let(open) }
        }
    }
    return { showing = true }
}

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("TooGenericExceptionCaught")
@Composable
internal fun TemplatePicker(store: NotesBrowseStore, close: () -> Unit, create: (String, String) -> Unit) {
    var title by rememberSaveable { mutableStateOf("") }
    var templates by remember { mutableStateOf<List<TemplateSummary>?>(null) }
    var error by remember { mutableStateOf<UserFacingError?>(null) }
    LaunchedEffect(store) {
        try {
            templates = store.reader.templates()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            val mapped = store.mapping().userFacing(failure)
            store.storageLog.error("the note templates could not be read", LogDetail.Code(mapped.code))
            error = mapped
        }
    }
    MemrySheet(onDismissRequest = close, title = stringResource(R.string.connections_new_template)) {
        val description = stringResource(R.string.connections_new_title)
        OutlinedTextField(
            value = title,
            onValueChange = { title = it },
            singleLine = true,
            label = { Text(stringResource(R.string.notes_rename_field_label)) },
            modifier = Modifier.fillMaxWidth().padding(horizontal = Tokens.Space.screenInline)
                .semantics { contentDescription = description }
        )
        error?.let { ErrorNotice(error = it) }
        if (error == null && templates == null) CircularProgressIndicator()
        LazyColumn {
            items(templates.orEmpty(), key = { it.id }) { template ->
                Row(
                    Modifier.fillMaxWidth().clickable(role = Role.Button) { create(template.id, title) }
                        .heightIn(min = Tokens.Size.minimumHitArea)
                        .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    StoredIcon(value = template.icon, fallback = MemryIcons.article)
                    Column {
                        Text(template.name, style = Tokens.Typography.body.style, color = Tokens.Text.primary.color)
                        template.description?.let {
                            Text(it, style = Tokens.Typography.caption.style, color = Tokens.Text.secondary.color)
                        }
                    }
                }
            }
        }
    }
}
