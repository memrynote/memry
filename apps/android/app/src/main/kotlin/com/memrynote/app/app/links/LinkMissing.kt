package com.memrynote.app.app.links

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import com.memrynote.app.R
import com.memrynote.app.app.shell.VaultTab
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.Tokens

enum class AppLinkMissingKind {
    PROJECT,
    INBOX,
    CALENDAR,
    VAULT
}

enum class AppLinkWriteKind {
    NEW_NOTE,
    CAPTURE,
    NEW_TASK
}

sealed interface LinkMissing {
    data class OtherVault(val kind: ContinuationKind) : LinkMissing

    data class OtherVaultDestination(val kind: AppLinkMissingKind) : LinkMissing

    data class PageOff(val page: VaultTab) : LinkMissing

    data class WriteUnavailable(val kind: AppLinkWriteKind) : LinkMissing
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LinkMissingSheet(missing: LinkMissing, deviceNoun: String, onDismiss: () -> Unit, modifier: Modifier = Modifier) {
    val title = missingTitle(missing, deviceNoun)
    val detail = missingDetail(missing, deviceNoun)
    val icon = missingIcon(missing)

    MemrySheet(
        onDismissRequest = onDismiss,
        title = title,
        skipPartiallyExpanded = true,
        modifier = modifier.testTag("link.missing")
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .padding(
                        horizontal = Tokens.Space.screenInline,
                        vertical = Tokens.Space.inset
                    ),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.section)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Space.medium),
                verticalAlignment = Alignment.Top
            ) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = Tokens.Text.secondary.color
                )
                Text(
                    text = detail,
                    style = Tokens.Typography.body.style,
                    color = Tokens.Text.secondary.color,
                    modifier = Modifier.weight(1f)
                )
            }
            MemryButton(
                kind = MemryButtonKind.PRIMARY,
                onClick = onDismiss,
                modifier = Modifier.testTag("link.missing.done")
            ) {
                Text(text = stringResource(R.string.shell_link_missing_done))
            }
        }
    }
}

@Composable
private fun missingTitle(missing: LinkMissing, deviceNoun: String): String = when (missing) {
    is LinkMissing.OtherVault -> stringResource(otherVaultTitleRes(missing.kind))

    is LinkMissing.OtherVaultDestination -> stringResource(otherVaultDestinationTitleRes(missing.kind))

    is LinkMissing.PageOff ->
        stringResource(
            R.string.shell_link_missing_page_off_title,
            stringResource(missing.page.titleRes),
            deviceNoun
        )

    is LinkMissing.WriteUnavailable -> stringResource(writeUnavailableTitleRes(missing.kind))
}

private fun otherVaultTitleRes(kind: ContinuationKind): Int = when (kind) {
    ContinuationKind.NOTE -> R.string.shell_link_missing_note_title
    ContinuationKind.TASK -> R.string.shell_link_missing_task_title
    ContinuationKind.JOURNAL -> R.string.shell_link_missing_journal_title
}

private fun otherVaultDestinationTitleRes(kind: AppLinkMissingKind): Int = when (kind) {
    AppLinkMissingKind.PROJECT -> R.string.shell_link_missing_project_title
    AppLinkMissingKind.INBOX -> R.string.shell_link_missing_inbox_title
    AppLinkMissingKind.CALENDAR -> R.string.shell_link_missing_calendar_title
    AppLinkMissingKind.VAULT -> R.string.shell_link_missing_vault_title
}

private fun writeUnavailableTitleRes(kind: AppLinkWriteKind): Int = when (kind) {
    AppLinkWriteKind.NEW_NOTE -> R.string.shell_link_missing_new_note_title
    AppLinkWriteKind.CAPTURE -> R.string.shell_link_missing_capture_title
    AppLinkWriteKind.NEW_TASK -> R.string.shell_link_missing_new_task_title
}

@Composable
private fun missingDetail(missing: LinkMissing, deviceNoun: String): String = when (missing) {
    is LinkMissing.OtherVault,
    is LinkMissing.OtherVaultDestination ->
        stringResource(R.string.shell_link_missing_other_vault_detail, deviceNoun)

    is LinkMissing.PageOff ->
        stringResource(R.string.shell_link_missing_page_off_detail)

    is LinkMissing.WriteUnavailable ->
        stringResource(R.string.shell_link_missing_write_unavailable_detail, deviceNoun)
}

@Composable
private fun missingIcon(missing: LinkMissing): ImageVector = when (missing) {
    is LinkMissing.OtherVault ->
        when (missing.kind) {
            ContinuationKind.NOTE -> MemryIcons.notes
            ContinuationKind.TASK -> MemryIcons.tasks
            ContinuationKind.JOURNAL -> MemryIcons.calendar
        }

    is LinkMissing.OtherVaultDestination ->
        when (missing.kind) {
            AppLinkMissingKind.PROJECT,
            AppLinkMissingKind.VAULT -> MemryIcons.folder

            AppLinkMissingKind.INBOX -> MemryIcons.inbox

            AppLinkMissingKind.CALENDAR -> MemryIcons.calendar
        }

    is LinkMissing.PageOff -> MemryIcons.visibilityOff

    is LinkMissing.WriteUnavailable -> MemryIcons.editOff
}
