package com.memrynote.app.features.notes

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import com.memrynote.app.R
import com.memrynote.app.design.BackNavigationIcon
import com.memrynote.app.design.Tokens

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NoteStubScreen(noteTitle: String?, onBack: () -> Unit, modifier: Modifier = Modifier) {
    val resolvedTitle = noteTitle?.takeIf { it.isNotEmpty() } ?: stringResource(R.string.notes_untitled)
    Scaffold(
        modifier = modifier.fillMaxSize().testTag("note.stub"),
        containerColor = Tokens.Canvas.background.color,
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        text = resolvedTitle,
                        style = Tokens.Typography.screenTitle.style,
                        color = Tokens.Text.primary.color
                    )
                },
                navigationIcon = { BackNavigationIcon(onClick = onBack) },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = Tokens.Canvas.background.color)
            )
        }
    ) { innerPadding ->
        Box(
            modifier = Modifier.fillMaxSize().padding(innerPadding).padding(Tokens.Space.screenInline),
            contentAlignment = Alignment.Center
        ) {
            Text(
                text = resolvedTitle,
                style = Tokens.Typography.body.style,
                color = Tokens.Text.secondary.color
            )
        }
    }
}
