package com.memrynote.app.design

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.union
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SheetState
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList")
@Composable
fun MemrySheet(
    onDismissRequest: () -> Unit,
    title: String,
    modifier: Modifier = Modifier,
    confirm: (@Composable () -> Unit)? = null,
    skipPartiallyExpanded: Boolean = false,
    sheetState: SheetState =
        rememberModalBottomSheetState(skipPartiallyExpanded = skipPartiallyExpanded),
    content: @Composable ColumnScope.() -> Unit
) {
    ModalBottomSheet(
        onDismissRequest = onDismissRequest,
        modifier = modifier,
        sheetState = sheetState,
        containerColor = Tokens.Canvas.background.color,
        contentColor = Tokens.Text.primary.color,
        dragHandle = {
            Box(
                modifier =
                    Modifier.sizeIn(
                        minWidth = Tokens.Size.minimumHitArea,
                        minHeight = Tokens.Size.minimumHitArea
                    ),
                contentAlignment = Alignment.Center
            ) {
                BottomSheetDefaults.DragHandle(color = Tokens.Line.border.color)
            }
        },
        contentWindowInsets = { WindowInsets.ime.union(WindowInsets.navigationBars) }
    ) {
        Row(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .padding(
                        horizontal = Tokens.Space.screenInline,
                        vertical = Tokens.Space.small
                    ),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = title,
                style = Tokens.Typography.heading.style,
                color = Tokens.Text.primary.color,
                modifier = Modifier.weight(1f).semantics { heading() }
            )
            if (confirm != null) {
                confirm()
            }
        }
        content()
    }
}
