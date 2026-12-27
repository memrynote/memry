package com.memrynote.app.design.gallery

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.BackNavigationIcon
import com.memrynote.app.design.ChoiceRow
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.FieldGroup
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemryTextField
import com.memrynote.app.design.NoticeScreen
import com.memrynote.app.design.NoticeTone
import com.memrynote.app.design.OrDivider
import com.memrynote.app.design.Provider
import com.memrynote.app.design.ProviderButton
import com.memrynote.app.design.TitleMenuAppBarTitle
import com.memrynote.app.design.TitleMenuHeader
import com.memrynote.app.design.Tokens

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun GalleryActionsSection() {
    var status by remember { mutableStateOf("Ready") }

    GalleryScrollColumn(title = "Actions") {
        TopAppBar(
            title = { Text(text = "Navigation") },
            navigationIcon = {
                BackNavigationIcon(
                    onClick = { status = "Back tapped" },
                    modifier = Modifier.testTag("gallery.actions.back")
                )
            },
            colors =
                TopAppBarDefaults.topAppBarColors(
                    containerColor = Tokens.Canvas.surface.color,
                    titleContentColor = Tokens.Text.primary.color
                )
        )
        Text(
            text = status,
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color
        )
        MemryButton(
            kind = MemryButtonKind.PRIMARY,
            onClick = { status = "Primary tapped" },
            modifier = Modifier.testTag("gallery.actions.primary")
        ) {
            Text(text = "Continue")
        }
        MemryButton(
            kind = MemryButtonKind.SECONDARY,
            onClick = { status = "Secondary tapped" },
            modifier = Modifier.testTag("gallery.actions.secondary")
        ) {
            Text(text = "Use another method")
        }
        MemryButton(
            kind = MemryButtonKind.DESTRUCTIVE,
            onClick = { status = "Destructive tapped" },
            modifier = Modifier.testTag("gallery.actions.destructive")
        ) {
            Text(text = "Sign out and remove vault")
        }
        MemryButton(
            kind = MemryButtonKind.PRIMARY,
            onClick = {},
            enabled = false,
            modifier = Modifier.testTag("gallery.actions.disabled")
        ) {
            Text(text = "Disabled primary action")
        }
        ProviderButton(
            provider = Provider.GOOGLE,
            onClick = { status = "Google tapped" },
            modifier = Modifier.testTag("gallery.actions.google")
        )
    }
}

@Composable
internal fun GalleryFieldsSection() {
    var email by remember { mutableStateOf("kaan@memrynote.com") }
    var code by remember { mutableStateOf("1234") }

    GalleryScrollColumn(title = "Fields") {
        MemryTextField(
            value = email,
            onValueChange = { email = it },
            label = "Email address",
            placeholder = "you@example.com",
            modifier = Modifier.testTag("gallery.fields.email")
        )
        MemryTextField(
            value = code,
            onValueChange = { code = it },
            label = "Verification code",
            placeholder = "6-digit code",
            isError = true,
            supportingText = "A Memry code is six digits.",
            modifier = Modifier.testTag("gallery.fields.error")
        )
        OrDivider(modifier = Modifier.testTag("gallery.fields.or"))
        FieldGroup(
            label = "Vault location",
            modifier = Modifier.testTag("gallery.fields.group")
        ) {
            Text(text = "Internal encrypted storage")
        }
    }
}

@Composable
internal fun GalleryChoiceSection() {
    var picked by remember { mutableStateOf("None") }

    GalleryScrollColumn(title = "Choice rows") {
        Text(
            text = "Picked: $picked",
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color
        )
        ChoiceRow(
            icon = MemryIcons.phoneWithComputer,
            title = "Link from another device",
            detail = "Scan a code shown on a signed-in Mac or phone.",
            tinted = true,
            onClick = { picked = "Link" },
            modifier = Modifier.testTag("gallery.choice.tinted")
        )
        ChoiceRow(
            icon = MemryIcons.folder,
            title = "Enter your recovery phrase",
            detail = "Type the 24-word phrase you saved when creating your account.",
            tinted = false,
            onClick = { picked = "Phrase" },
            modifier = Modifier.testTag("gallery.choice.plain")
        )
    }
}

@Composable
internal fun GalleryErrorsSection() {
    GalleryScrollColumn(title = "Errors") {
        ErrorNotice(
            error =
                UserFacingError(
                    code = ErrorCode("recovery.wrongWordCount"),
                    title = "A recovery phrase is 24 words.",
                    guidance = "Check for a missing or repeated word.",
                    recourse = UserFacingError.Recourse.RETRY,
                    isUserVisible = true
                ),
            modifier = Modifier.testTag("gallery.errors.retry")
        )
        ErrorNotice(
            error =
                UserFacingError(
                    code = ErrorCode("api.rateLimited"),
                    title = "Memry is being asked to slow down.",
                    guidance = "Nothing has been lost. Try again in a moment.",
                    recourse = UserFacingError.Recourse.RETRY_LATER,
                    isUserVisible = true
                ),
            modifier = Modifier.testTag("gallery.errors.retryLater")
        )
        ErrorNotice(
            error =
                UserFacingError(
                    code = ErrorCode("api.deviceRevoked"),
                    title = "This device's access to your account was revoked.",
                    guidance = "Its copy of your vault has been removed. Sign in again to use Memry here.",
                    recourse = UserFacingError.Recourse.BLOCKED,
                    isUserVisible = true
                ),
            modifier = Modifier.testTag("gallery.errors.blocked")
        )
        ErrorNotice(
            error =
                UserFacingError(
                    code = ErrorCode("shell.unrecognised"),
                    title = "Memry hit a problem it could not identify.",
                    guidance = "As far as Memry can tell nothing was changed. Try again.",
                    recourse = UserFacingError.Recourse.RETRY,
                    isUserVisible = true
                ),
            code = "shell.unrecognised",
            modifier = Modifier.testTag("gallery.errors.withCode")
        )
    }
}

@Composable
internal fun GalleryNoticeSection() {
    var destructive by remember { mutableStateOf(false) }

    NoticeScreen(
        icon = if (destructive) MemryIcons.phoneOff else MemryIcons.schedule,
        tone = if (destructive) NoticeTone.DESTRUCTIVE else NoticeTone.NEUTRAL,
        title =
            if (destructive) {
                "This device's access was revoked."
            } else {
                "Your setup session expired."
            },
        detail =
            if (destructive) {
                "Its local copy of your vault has been removed. Sign in again to reconnect."
            } else {
                "Nothing was changed on this device. Start sign-in again to continue."
            },
        modifier = Modifier.testTag("gallery.notice.screen")
    ) {
        MemryButton(
            kind = if (destructive) MemryButtonKind.DESTRUCTIVE else MemryButtonKind.PRIMARY,
            onClick = { destructive = !destructive },
            modifier = Modifier.testTag("gallery.notice.toggleTone")
        ) {
            Text(text = if (destructive) "Show neutral notice" else "Show destructive notice")
        }
        MemryButton(
            kind = MemryButtonKind.SECONDARY,
            onClick = {}
        ) {
            Text(text = "Learn more")
        }
    }
}

@Composable
internal fun GalleryHeaderSection() {
    var selectedView by remember { mutableStateOf("Inbox") }

    GalleryScrollColumn(title = "Title menu headers") {
        TitleMenuHeader(
            title = selectedView,
            subtitle = "12 items",
            menuClickLabel = "Switch view",
            tag = "gallery.header.menu",
            accessory = {
                Text(
                    text = "1 fetching",
                    style = Tokens.Typography.supporting.style,
                    color = Tokens.Inbox.stale.color
                )
            }
        ) { dismiss ->
            GalleryViewMenuItems(onSelect = { selectedView = it }, dismiss = dismiss)
        }
        TitleMenuHeader(
            title = "3 selected",
            subtitle = "Select mode",
            showsMenu = false,
            menuClickLabel = "",
            tag = "gallery.header.plain"
        )
        GalleryHeaderAppBar(selectedView = selectedView, onSelect = { selectedView = it })
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun GalleryHeaderAppBar(selectedView: String, onSelect: (String) -> Unit) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        TopAppBar(
            title = {
                TitleMenuAppBarTitle(
                    title = selectedView,
                    menuClickLabel = "Switch view",
                    tag = "gallery.header.appBar"
                ) { dismiss ->
                    GalleryViewMenuItems(onSelect = onSelect, dismiss = dismiss)
                }
            },
            colors =
                TopAppBarDefaults.topAppBarColors(
                    containerColor = Tokens.Canvas.surface.color,
                    titleContentColor = Tokens.Text.primary.color
                )
        )
    }
}

@Composable
private fun GalleryViewMenuItems(onSelect: (String) -> Unit, dismiss: () -> Unit) {
    DropdownMenuItem(
        text = { Text(text = "Inbox") },
        onClick = {
            onSelect("Inbox")
            dismiss()
        }
    )
    DropdownMenuItem(
        text = { Text(text = "Snoozed") },
        onClick = {
            onSelect("Snoozed")
            dismiss()
        }
    )
}
