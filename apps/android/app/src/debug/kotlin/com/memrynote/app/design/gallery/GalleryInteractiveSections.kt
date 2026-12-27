package com.memrynote.app.design.gallery

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.core.ThisDevice
import com.memrynote.app.design.BrandLockup
import com.memrynote.app.design.EmojiPickerSheet
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemryMark
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.SheetConfirmButton
import com.memrynote.app.design.StoredIcon
import com.memrynote.app.design.ThisDeviceIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.UndoSnackbarHost
import com.memrynote.app.design.blockSurface
import com.memrynote.app.design.chromeSurface
import com.memrynote.app.design.showUndo
import kotlinx.coroutines.launch

private val STANDALONE_MARK_HEIGHT = 28.dp

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun GallerySheetsSection() {
    var open by remember { mutableStateOf(true) }
    var confirmed by remember { mutableIntStateOf(0) }

    GalleryScrollColumn(title = "Sheets") {
        Text(
            text = "Confirmed count: $confirmed",
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color,
            modifier = Modifier.testTag("gallery.sheets.status")
        )
        MemryButton(
            kind = MemryButtonKind.PRIMARY,
            onClick = { open = true },
            modifier = Modifier.testTag("gallery.sheets.open")
        ) {
            Text(text = "Open sheet")
        }
    }

    if (open) {
        MemrySheet(
            onDismissRequest = { open = false },
            title = "New project",
            confirm = {
                SheetConfirmButton(
                    label = "Create project",
                    onClick = {
                        confirmed += 1
                        open = false
                    },
                    modifier = Modifier.testTag("gallery.sheets.confirm")
                )
            }
        ) {
            Column(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.inset),
                verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
            ) {
                Text(
                    text = "Sheets use Material ModalBottomSheet on Canvas.background with a heading title.",
                    style = Tokens.Typography.body.style,
                    color = Tokens.Text.secondary.color
                )
                SheetConfirmButton(label = "Disabled confirm", enabled = false, onClick = {})
            }
        }
    }
}

@Composable
internal fun GalleryEmojiSection() {
    var open by remember { mutableStateOf(true) }
    var selected by remember { mutableStateOf<String?>("\uD83C\uDF31") }

    GalleryScrollColumn(title = "Emoji picker") {
        Text(
            text = "Selected: ${selected ?: "None"}",
            style = Tokens.Typography.body.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.testTag("gallery.emoji.selected")
        )
        MemryButton(
            kind = MemryButtonKind.PRIMARY,
            onClick = { open = true },
            modifier = Modifier.testTag("gallery.emoji.open")
        ) {
            Text(text = "Choose icon")
        }
    }

    if (open) {
        EmojiPickerSheet(
            current = selected,
            onChoose = { chosen ->
                selected = chosen
                open = false
            },
            onDismiss = { open = false }
        )
    }
}

@Composable
internal fun GallerySnackbarSection() {
    val hostState = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val undoLabel = stringResource(R.string.design_undo)
    var lastOutcome by remember { mutableStateOf("Idle") }

    LaunchedEffect(undoLabel) {
        val undone = hostState.showUndo("Note archived.", undoLabel, SnackbarDuration.Long)
        lastOutcome = if (undone) "Undone" else "Dismissed"
    }

    Scaffold(
        contentWindowInsets = WindowInsets.safeDrawing,
        containerColor = Tokens.Canvas.background.color,
        snackbarHost = { UndoSnackbarHost(hostState = hostState, tag = "gallery.snackbar") }
    ) { insets ->
        GallerySnackbarControls(
            lastOutcome = lastOutcome,
            onShowUndo = {
                scope.launch {
                    val undone = hostState.showUndo("Task completed.", undoLabel, SnackbarDuration.Long)
                    lastOutcome = if (undone) "Undone" else "Dismissed"
                }
            },
            onShowPlain = {
                scope.launch {
                    hostState.showSnackbar("Copied link to clipboard.", duration = SnackbarDuration.Short)
                    lastOutcome = "Plain dismissed"
                }
            },
            modifier = Modifier.padding(insets)
        )
    }
}

@Composable
private fun GallerySnackbarControls(
    lastOutcome: String,
    onShowUndo: () -> Unit,
    onShowPlain: () -> Unit,
    modifier: Modifier = Modifier
) {
    Column(
        modifier =
            modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.inset),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.inset)
    ) {
        Text(
            text = "Undo snackbar",
            style = Tokens.Typography.screenTitle.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.semantics { heading() }
        )
        Text(
            text = "Outcome: $lastOutcome",
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color,
            modifier = Modifier.testTag("gallery.snackbar.outcome")
        )
        MemryButton(
            kind = MemryButtonKind.PRIMARY,
            onClick = onShowUndo,
            modifier = Modifier.testTag("gallery.snackbar.showUndo")
        ) {
            Text(text = "Show with Undo")
        }
        MemryButton(
            kind = MemryButtonKind.SECONDARY,
            onClick = onShowPlain,
            modifier = Modifier.testTag("gallery.snackbar.showPlain")
        ) {
            Text(text = "Show without Undo")
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun GalleryIconsSection() {
    GalleryScrollColumn(title = "Icons & Brand") {
        Text(
            text = "Brand lockup & mark",
            style = Tokens.Typography.heading.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.semantics { heading() }
        )
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.section),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.small),
            itemVerticalAlignment = Alignment.CenterVertically
        ) {
            BrandLockup(modifier = Modifier.testTag("gallery.icons.lockup"))
            MemryMark(
                modifier = Modifier.height(STANDALONE_MARK_HEIGHT).testTag("gallery.icons.mark")
            )
        }
        GalleryStoredAndDeviceIcons()
        GalleryMemryIconGrid()
    }
}

@Composable
private fun GalleryStoredAndDeviceIcons() {
    val phone = ThisDevice(isTablet = false)
    val tablet = ThisDevice(isTablet = true)

    Text(
        text = "StoredIcon cases",
        style = Tokens.Typography.heading.style,
        color = Tokens.Text.primary.color,
        modifier = Modifier.semantics { heading() }
    )
    Row(
        modifier = Modifier.fillMaxWidth().blockSurface().padding(Tokens.Space.inset),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.section),
        verticalAlignment = Alignment.CenterVertically
    ) {
        StoredIcon(value = "\uD83C\uDF31", fallback = MemryIcons.folder)
        StoredIcon(value = "custom:photo-1", fallback = MemryIcons.folder)
        StoredIcon(value = "Folder", fallback = MemryIcons.folder)
        StoredIcon(value = null, fallback = MemryIcons.folder)
    }
    Text(
        text = "ThisDeviceIcons",
        style = Tokens.Typography.heading.style,
        color = Tokens.Text.primary.color,
        modifier = Modifier.semantics { heading() }
    )
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .chromeSurface(shape = RoundedCornerShape(Tokens.Radius.card))
                .padding(Tokens.Space.inset),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.inset),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(ThisDeviceIcons.device(phone), contentDescription = null, tint = Tokens.Text.primary.color)
        Icon(ThisDeviceIcons.off(phone), contentDescription = null, tint = Tokens.Text.primary.color)
        Icon(ThisDeviceIcons.withComputer(phone), contentDescription = null, tint = Tokens.Text.primary.color)
        Icon(ThisDeviceIcons.device(tablet), contentDescription = null, tint = Tokens.Text.primary.color)
        Icon(ThisDeviceIcons.off(tablet), contentDescription = null, tint = Tokens.Text.primary.color)
        Icon(ThisDeviceIcons.withComputer(tablet), contentDescription = null, tint = Tokens.Text.primary.color)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun GalleryMemryIconGrid() {
    Text(
        text = "MemryIcons",
        style = Tokens.Typography.heading.style,
        color = Tokens.Text.primary.color,
        modifier = Modifier.semantics { heading() }
    )
    val glyphs =
        listOf(
            MemryIcons.add,
            MemryIcons.back,
            MemryIcons.check,
            MemryIcons.chevronForward,
            MemryIcons.arrowDown,
            MemryIcons.refresh,
            MemryIcons.schedule,
            MemryIcons.warning,
            MemryIcons.checkCircle,
            MemryIcons.search,
            MemryIcons.close,
            MemryIcons.folder,
            MemryIcons.emojiPeople,
            MemryIcons.emojiNature,
            MemryIcons.emojiFoods,
            MemryIcons.emojiActivity,
            MemryIcons.emojiPlaces,
            MemryIcons.emojiObjects,
            MemryIcons.emojiSymbols,
            MemryIcons.emojiFlags
        )
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.inset),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.inset)
    ) {
        for (glyph in glyphs) {
            Icon(imageVector = glyph, contentDescription = null, tint = Tokens.Text.primary.color)
        }
    }
}
