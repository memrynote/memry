@file:Suppress("MatchingDeclarationName")

package com.memrynote.app.design

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.memrynote.app.R

internal enum class IconPickerTab {
    EMOJI,
    ICONS
}

private const val SELECTED_TILE_ALPHA = 0.15f
private val PICKER_GRID_MAX_HEIGHT = 420.dp
private val ICON_GLYPH_SIZE = 22.dp
private val QUICK_RECOLOR_BADGE_SIZE = 28.dp
private val PREVIEW_BADGE_SIZE = 56.dp
private val PREVIEW_BADGE_RADIUS = 14.dp
private val SWATCH_RADIUS = 10.dp
private val SWATCH_SELECTED_BORDER = 2.dp
private val SWATCH_UNSELECTED_BORDER = 1.dp
private val SWATCH_CHECK_SIZE = 16.dp

@Composable
internal fun IconPickerTabRow(selectedTab: IconPickerTab, onSelectTab: (IconPickerTab) -> Unit) {
    val tabs = IconPickerTab.entries
    SingleChoiceSegmentedButtonRow(
        modifier =
            Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.tight)
                .testTag("iconPicker.tabs")
    ) {
        tabs.forEachIndexed { index, tab ->
            val labelRes =
                when (tab) {
                    IconPickerTab.EMOJI -> R.string.design_icon_tab_emoji
                    IconPickerTab.ICONS -> R.string.design_icon_tab_icons
                }
            SegmentedButton(
                selected = selectedTab == tab,
                onClick = { onSelectTab(tab) },
                shape = SegmentedButtonDefaults.itemShape(index = index, count = tabs.size),
                colors =
                    SegmentedButtonDefaults.colors(
                        activeContainerColor = Tokens.Canvas.surfaceActive.color,
                        activeContentColor = Tokens.Text.primary.color,
                        inactiveContainerColor = Tokens.Canvas.background.color,
                        inactiveContentColor = Tokens.Text.secondary.color,
                        activeBorderColor = Tokens.Line.border.color,
                        inactiveBorderColor = Tokens.Line.border.color
                    ),
                modifier = Modifier.testTag("iconPicker.tab.${tab.name.lowercase()}")
            ) {
                Text(text = stringResource(labelRes), style = Tokens.Typography.label.style)
            }
        }
    }
}

@Composable
internal fun QuickRecolorRow(current: String, currentColor: String?, onClick: () -> Unit) {
    val resolvedColor = IconColor.resolve(currentColor)
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.tight)
                .background(
                    color = Tokens.Canvas.surface.color,
                    shape = RoundedCornerShape(Tokens.Radius.control)
                )
                .clickable(role = Role.Button, onClick = onClick)
                .sizeIn(minHeight = Tokens.Size.minimumHitArea)
                .padding(horizontal = Tokens.Space.medium, vertical = Tokens.Space.small)
                .testTag("iconPicker.quickRecolor"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        StoredIcon(
            value = current,
            badge = true,
            iconColor = currentColor,
            badgeSize = QUICK_RECOLOR_BADGE_SIZE
        )
        Text(
            text = stringResource(R.string.design_icon_change_background),
            style = Tokens.Typography.body.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.weight(1f)
        )
        Text(
            text = stringResource(resolvedColor.accessibilityNameRes),
            style = Tokens.Typography.caption.style,
            color = Tokens.Text.secondary.color
        )
        Icon(
            imageVector = MemryIcons.chevronForward,
            contentDescription = null,
            tint = Tokens.Text.tertiary.color,
            modifier = Modifier.size(SWATCH_CHECK_SIZE)
        )
    }
}

@Composable
internal fun HugeIconsPickerGrid(
    query: String,
    current: String?,
    onChoose: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val trimmed = query.trim()
    val names =
        remember(trimmed, context) {
            if (trimmed.isEmpty()) HugeIconCatalog.allNames(context) else HugeIconCatalog.search(trimmed, context)
        }
    LazyVerticalGrid(
        columns = GridCells.Adaptive(minSize = Tokens.Size.minimumHitArea),
        modifier = modifier.fillMaxWidth().heightIn(max = PICKER_GRID_MAX_HEIGHT).testTag("iconPicker.hugeIconsGrid"),
        contentPadding = PaddingValues(horizontal = Tokens.Space.small, vertical = Tokens.Space.medium),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
    ) {
        if (names.isEmpty()) {
            item(span = { GridItemSpan(maxLineSpan) }) {
                Text(
                    text = stringResource(R.string.design_icon_no_results, trimmed),
                    style = Tokens.Typography.body.style,
                    color = Tokens.Text.secondary.color,
                    modifier = Modifier.fillMaxWidth().padding(Tokens.Space.screenInline)
                )
            }
        } else {
            items(items = names, key = { it }) { name ->
                val stored = "icon:$name"
                HugeIconGridCell(
                    name = name,
                    isSelected = stored == current,
                    onClick = { onChoose(stored) }
                )
            }
        }
    }
}

@Composable
private fun HugeIconGridCell(name: String, isSelected: Boolean, onClick: () -> Unit) {
    val label = remember(name) { HugeIconCatalog.displayName(name) }
    val bg =
        if (isSelected) {
            Tokens.Text.secondary.color.copy(alpha = SELECTED_TILE_ALPHA)
        } else {
            Color.Transparent
        }
    Box(
        modifier =
            Modifier
                .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                .background(color = bg, shape = RoundedCornerShape(Tokens.Radius.control))
                .clickable(role = Role.Button, onClick = onClick)
                .semantics(mergeDescendants = true) {
                    role = Role.Button
                    contentDescription = label
                    selected = isSelected
                },
        contentAlignment = Alignment.Center
    ) {
        HugeIconView(
            name = name,
            tint = Tokens.Text.primary.color,
            modifier = Modifier.size(ICON_GLYPH_SIZE)
        )
    }
}

@Suppress("LongParameterList")
@Composable
internal fun IconColorStepContent(
    pendingIcon: String,
    currentIcon: String?,
    selectedColor: IconColor,
    onSelectColor: (IconColor) -> Unit,
    onBack: () -> Unit,
    onRemove: () -> Unit,
    modifier: Modifier = Modifier
) {
    Column(
        modifier =
            modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small)
                .testTag("iconPicker.colorStep"),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.section)
    ) {
        Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            TextButton(
                onClick = onBack,
                modifier =
                    Modifier
                        .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                        .testTag("iconPicker.colorStep.back")
            ) {
                Text(text = stringResource(R.string.design_back))
            }
            Spacer(modifier = Modifier.weight(1f))
        }
        StoredIcon(
            value = pendingIcon,
            badge = true,
            iconColor = selectedColor.storedValue,
            badgeSize = PREVIEW_BADGE_SIZE,
            cornerRadius = PREVIEW_BADGE_RADIUS
        )
        IconColorSwatchGrid(selectedColor = selectedColor, onSelectColor = onSelectColor)
        if (currentIcon != null) {
            TextButton(
                onClick = onRemove,
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .sizeIn(minHeight = Tokens.Size.minimumHitArea)
                        .testTag("iconPicker.colorStep.remove")
            ) {
                Text(
                    text = stringResource(R.string.design_icon_remove),
                    color = Tokens.Interaction.destructive.color,
                    style = Tokens.Typography.label.style
                )
            }
        }
    }
}

@Composable
private fun IconColorSwatchGrid(selectedColor: IconColor, onSelectColor: (IconColor) -> Unit) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        for (row in IconColor.rows) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small)
            ) {
                for (swatch in row) {
                    IconColorSwatchCell(
                        swatch = swatch,
                        isSelected = swatch == selectedColor,
                        onClick = { onSelectColor(swatch) },
                        modifier = Modifier.weight(1f)
                    )
                }
            }
        }
    }
}

@Composable
private fun IconColorSwatchCell(
    swatch: IconColor,
    isSelected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val tone = swatch.tone
    val shape = RoundedCornerShape(SWATCH_RADIUS)
    val label = stringResource(swatch.accessibilityNameRes)
    Box(
        modifier =
            modifier
                .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                .aspectRatio(1f)
                .background(tone.swatchBg.color, shape)
                .border(
                    width = if (isSelected) SWATCH_SELECTED_BORDER else SWATCH_UNSELECTED_BORDER,
                    color = if (isSelected) tone.fg.color else tone.swatchBorder.color,
                    shape = shape
                )
                .clickable(role = Role.Button, onClick = onClick)
                .testTag("iconPicker.swatch.${swatch.raw}")
                .semantics(mergeDescendants = true) {
                    role = Role.Button
                    contentDescription = label
                    selected = isSelected
                },
        contentAlignment = Alignment.Center
    ) {
        if (isSelected) {
            Icon(
                imageVector = MemryIcons.check,
                contentDescription = null,
                tint = tone.swatchCheck.color,
                modifier = Modifier.size(SWATCH_CHECK_SIZE)
            )
        }
    }
}
