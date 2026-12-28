package com.memrynote.app.features.settings.tags

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.MemryTextField
import com.memrynote.app.design.StoredIconValue
import com.memrynote.app.design.Tokens
import com.memrynote.core.TagItem

private val SWATCH_DOT_SIZE = 32.dp
private val SWATCH_RING_WIDTH = 2.dp
private val SWATCH_CHECK_SIZE = 16.dp

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Suppress("LongMethod")
@Composable
fun TagStyleSheet(
    tag: TagItem,
    onSave: (color: String?, icon: String?) -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier
) {
    var selectedColor by rememberSaveable(tag.name) { mutableStateOf(tag.color) }
    var iconDraft by rememberSaveable(tag.name) { mutableStateOf(StoredIconValue.emoji(tag.icon).orEmpty()) }
    val hasNonEmojiIcon = tag.icon != null && StoredIconValue.emoji(tag.icon) == null

    MemrySheet(
        onDismissRequest = onDismiss,
        title = "#${tag.name}",
        modifier = modifier.testTag("tags.styleSheet"),
        confirm = {
            TextButton(
                onClick = {
                    val savedIcon = StoredIconValue.savedTextFieldIcon(stored = tag.icon, typed = iconDraft)
                    onSave(selectedColor, savedIcon)
                },
                modifier =
                    Modifier
                        .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                        .testTag("tags.style.done")
            ) {
                Text(text = stringResource(R.string.design_done))
            }
        }
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.section)
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)) {
                Text(
                    text = stringResource(R.string.tags_style_color),
                    style = Tokens.Typography.caption.style,
                    color = Tokens.Text.secondary.color,
                    modifier = Modifier.semantics { heading() }
                )
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
                ) {
                    for (name in Tokens.Palette.names) {
                        val isSelected = selectedColor == name
                        val swatchColor = Tokens.Palette.color(name)
                        Box(
                            modifier =
                                Modifier
                                    .sizeIn(
                                        minWidth = Tokens.Size.minimumHitArea,
                                        minHeight = Tokens.Size.minimumHitArea
                                    )
                                    .clickable(role = Role.Button) { selectedColor = name }
                                    .semantics(mergeDescendants = true) {
                                        role = Role.Button
                                        contentDescription = name
                                        selected = isSelected
                                    }
                                    .testTag("tags.style.color.$name"),
                            contentAlignment = Alignment.Center
                        ) {
                            Box(
                                modifier =
                                    Modifier
                                        .size(SWATCH_DOT_SIZE)
                                        .background(swatchColor, CircleShape)
                                        .then(
                                            if (isSelected) {
                                                Modifier.border(
                                                    SWATCH_RING_WIDTH,
                                                    Tokens.Text.primary.color,
                                                    CircleShape
                                                )
                                            } else {
                                                Modifier
                                            }
                                        ),
                                contentAlignment = Alignment.Center
                            ) {
                                if (isSelected) {
                                    Icon(
                                        imageVector = MemryIcons.check,
                                        contentDescription = null,
                                        tint = Tokens.Canvas.background.color,
                                        modifier = Modifier.size(SWATCH_CHECK_SIZE)
                                    )
                                }
                            }
                        }
                    }
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)) {
                Text(
                    text = stringResource(R.string.tags_style_icon),
                    style = Tokens.Typography.caption.style,
                    color = Tokens.Text.secondary.color,
                    modifier = Modifier.semantics { heading() }
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small)
                ) {
                    MemryTextField(
                        value = iconDraft,
                        onValueChange = { iconDraft = it },
                        label = stringResource(R.string.tags_style_icon_placeholder),
                        modifier = Modifier.weight(1f).testTag("tags.style.iconField")
                    )
                    TextButton(
                        onClick = { iconDraft = "" },
                        modifier =
                            Modifier
                                .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                                .testTag("tags.style.noIcon")
                    ) {
                        Text(text = stringResource(R.string.tags_style_no_icon))
                    }
                }
                Text(
                    text =
                        stringResource(
                            if (hasNonEmojiIcon) {
                                R.string.tags_style_icon_from_desktop
                            } else {
                                R.string.tags_style_icon_footer
                            }
                        ),
                    style = Tokens.Typography.caption.style,
                    color = Tokens.Text.secondary.color
                )
            }

            Row(modifier = Modifier.fillMaxWidth()) {
                TextButton(
                    onClick = onDismiss,
                    modifier = Modifier.sizeIn(minHeight = Tokens.Size.minimumHitArea)
                ) {
                    Text(text = stringResource(R.string.notes_dialog_cancel))
                }
                Spacer(modifier = Modifier.weight(1f))
            }
        }
    }
}
