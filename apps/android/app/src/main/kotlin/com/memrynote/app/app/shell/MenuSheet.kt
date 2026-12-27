package com.memrynote.app.app.shell

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.Tokens

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MenuSheet(
    pages: List<VaultTab>,
    onSelect: (VaultTab) -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier
) {
    MemrySheet(
        onDismissRequest = onDismiss,
        title = stringResource(R.string.shell_tab_more),
        skipPartiallyExpanded = true,
        modifier = modifier.testTag("shell.menuSheet")
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .padding(bottom = Tokens.Space.inset)
        ) {
            for (page in pages) {
                MenuSheetRow(
                    icon = page.icon,
                    title = stringResource(page.titleRes),
                    tag = "menu.${page.id}",
                    onClick = { onSelect(page) }
                )
            }
            if (pages.isNotEmpty()) {
                HorizontalDivider(
                    modifier = Modifier.padding(vertical = Tokens.Space.tight),
                    color = Tokens.Line.border.color
                )
            }
            MenuSheetRow(
                icon = MemryIcons.settings,
                title = stringResource(R.string.shell_settings_title),
                tag = "menu.settings",
                onClick = { onSelect(VaultTab.MORE) }
            )
        }
    }
}

@Composable
private fun MenuSheetRow(icon: ImageVector, title: String, tag: String, onClick: () -> Unit) {
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .heightIn(min = Tokens.Size.minimumHitArea)
                .clickable(onClick = onClick)
                .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.medium)
                .testTag(tag),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.inset),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = Tokens.Text.primary.color
        )
        Text(
            text = title,
            style = Tokens.Typography.body.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.weight(1f)
        )
    }
}
