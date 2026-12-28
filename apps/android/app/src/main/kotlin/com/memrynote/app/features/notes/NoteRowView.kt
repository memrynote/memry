package com.memrynote.app.features.notes

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.StoredIcon
import com.memrynote.app.design.Tokens

private const val INDENT_LIMIT = 6
private const val INDENT_SP = 16
private const val CHEVRON_SLOT_SP = 16
private const val ICON_SLOT_SP = 20
private const val TITLE_GAP_SP = 6
private const val ACCESSIBILITY_FONT_SCALE = 1.5f
private const val DETAIL_TITLE_MAX_LINES_LARGE = 3
private const val DETAIL_PREVIEW_MAX_LINES = 2
private const val OPEN_CHEVRON_DEGREES = 90f
private val DETAIL_TAG_HORIZONTAL_PADDING = 4.dp
private val DETAIL_TAG_CORNER_RADIUS = 3.dp
private val DETAIL_STACK_SPACING = 2.dp

@Suppress("LongParameterList")
@Composable
fun TreeRowLabel(
    depth: Int,
    disclosure: Boolean?,
    emoji: String?,
    iconColor: String?,
    fallbackIcon: ImageVector,
    iconTint: Color,
    title: String,
    isPlaceholderTitle: Boolean,
    isEmphasized: Boolean,
    modifier: Modifier = Modifier,
    verticalAlignment: Alignment.Vertical = Alignment.CenterVertically,
    trailing: @Composable () -> Unit = {}
) {
    TreeRowLabel(
        depth = depth,
        disclosure = disclosure,
        emoji = emoji,
        iconColor = iconColor,
        fallbackIcon = fallbackIcon,
        iconTint = iconTint,
        verticalAlignment = verticalAlignment,
        modifier = modifier,
        titleContent = {
            Text(
                text = title,
                style =
                    Tokens.Typography.supporting.style.copy(
                        fontWeight = if (isEmphasized) FontWeight.Medium else FontWeight.Normal
                    ),
                color = if (isPlaceholderTitle) Tokens.Text.secondary.color else Tokens.Text.primary.color,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        },
        trailing = trailing
    )
}

@Suppress("LongParameterList")
@Composable
fun TreeRowLabel(
    depth: Int,
    disclosure: Boolean?,
    emoji: String?,
    iconColor: String?,
    fallbackIcon: ImageVector,
    iconTint: Color,
    titleContent: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    verticalAlignment: Alignment.Vertical = Alignment.CenterVertically,
    trailing: @Composable () -> Unit = {}
) {
    val density = LocalDensity.current
    val indent = with(density) { INDENT_SP.sp.toDp() }
    val chevronSlot = with(density) { CHEVRON_SLOT_SP.sp.toDp() }
    val iconSlot = with(density) { ICON_SLOT_SP.sp.toDp() }
    val titleGap = with(density) { TITLE_GAP_SP.sp.toDp() }
    val startPadding = Tokens.Space.small + indent * minOf(depth, INDENT_LIMIT)
    val iconTopPadding = if (verticalAlignment == Alignment.Top) Tokens.Space.small else 0.dp

    Row(
        modifier =
            modifier
                .fillMaxWidth()
                .heightIn(min = Tokens.Size.minimumHitArea)
                .padding(start = startPadding, end = Tokens.Space.tight),
        verticalAlignment = verticalAlignment
    ) {
        TreeRowLeadingSlots(
            disclosure = disclosure,
            emoji = emoji,
            iconColor = iconColor,
            fallbackIcon = fallbackIcon,
            iconTint = iconTint,
            chevronSlot = chevronSlot,
            iconSlot = iconSlot,
            topPadding = iconTopPadding
        )
        Spacer(modifier = Modifier.width(titleGap))
        Box(modifier = Modifier.weight(1f)) { titleContent() }
        Spacer(modifier = Modifier.width(Tokens.Space.tight))
        trailing()
    }
}

@Suppress("LongParameterList")
@Composable
private fun TreeRowLeadingSlots(
    disclosure: Boolean?,
    emoji: String?,
    iconColor: String?,
    fallbackIcon: ImageVector,
    iconTint: Color,
    chevronSlot: androidx.compose.ui.unit.Dp,
    iconSlot: androidx.compose.ui.unit.Dp,
    topPadding: androidx.compose.ui.unit.Dp
) {
    Box(
        modifier = Modifier.padding(top = topPadding).width(chevronSlot).clearAndSetSemantics {},
        contentAlignment = Alignment.Center
    ) {
        if (disclosure != null) {
            Icon(
                imageVector = MemryIcons.chevronForward,
                contentDescription = null,
                tint = Tokens.Text.tertiary.color,
                modifier = Modifier.size(chevronSlot).rotate(if (disclosure) OPEN_CHEVRON_DEGREES else 0f)
            )
        }
    }
    Box(
        modifier = Modifier.padding(top = topPadding).width(iconSlot).clearAndSetSemantics {},
        contentAlignment = Alignment.Center
    ) {
        StoredIcon(
            value = emoji,
            fallback = fallbackIcon,
            tint = iconTint,
            size = iconSlot,
            badge = true,
            iconColor = iconColor,
            badgeSize = iconSlot
        )
    }
}

/**
 * Reusable note row content for Notes browse, Search, Tasks, and Widgets.
 * Renders either the single-line compact row or the detailed row (date + up to 2 tags,
 * medium title, and 2-line marked preview without inline link actions).
 */
@Suppress("LongParameterList")
@Composable
fun NoteRowLabel(
    title: String,
    isPlaceholderTitle: Boolean,
    emoji: String?,
    iconColor: String?,
    dateText: String,
    style: NoteRowStyle,
    detail: NoteRowDetail?,
    modifier: Modifier = Modifier,
    depth: Int = 0,
    trailing: @Composable () -> Unit = {}
) {
    when (style) {
        NoteRowStyle.COMPACT -> {
            TreeRowLabel(
                depth = depth,
                disclosure = null,
                emoji = emoji,
                iconColor = iconColor,
                fallbackIcon = MemryIcons.notes,
                iconTint = Tokens.Text.tertiary.color,
                title = title,
                isPlaceholderTitle = isPlaceholderTitle,
                isEmphasized = false,
                modifier = modifier,
                trailing = trailing
            )
        }

        NoteRowStyle.DETAILED -> {
            TreeRowLabel(
                depth = depth,
                disclosure = null,
                emoji = emoji,
                iconColor = iconColor,
                fallbackIcon = MemryIcons.notes,
                iconTint = Tokens.Text.tertiary.color,
                verticalAlignment = Alignment.Top,
                modifier = modifier,
                titleContent = {
                    NoteRowDetailStack(
                        title = title,
                        isPlaceholderTitle = isPlaceholderTitle,
                        date = dateText,
                        detail = detail
                    )
                },
                trailing = trailing
            )
        }
    }
}

@Composable
fun NoteRowDetailStack(
    title: String,
    isPlaceholderTitle: Boolean,
    date: String,
    detail: NoteRowDetail?,
    modifier: Modifier = Modifier
) {
    val isLargeType = LocalDensity.current.fontScale >= ACCESSIBILITY_FONT_SCALE
    val tags = detail?.tags.orEmpty()
    val plainPreview = detail?.plainPreview?.replace('\n', ' ')?.trim().orEmpty()
    val accessibilityText =
        buildList {
            if (title.isNotEmpty()) add(title)
            if (date.isNotEmpty()) add(date)
            tags.forEach { add("#$it") }
            if (plainPreview.isNotEmpty()) add(plainPreview)
        }.joinToString(separator = ", ")

    Column(
        modifier =
            modifier
                .fillMaxWidth()
                .padding(vertical = Tokens.Space.small)
                .semantics(mergeDescendants = true) {
                    contentDescription = accessibilityText
                },
        verticalArrangement = Arrangement.spacedBy(DETAIL_STACK_SPACING)
    ) {
        if (date.isNotEmpty() || tags.isNotEmpty()) {
            NoteDetailMetaLine(date = date, tags = tags, stacked = isLargeType)
        }
        Text(
            text = title,
            style = Tokens.Typography.supporting.style.copy(fontWeight = FontWeight.Medium),
            color = if (isPlaceholderTitle) Tokens.Text.secondary.color else Tokens.Text.primary.color,
            maxLines = if (isLargeType) DETAIL_TITLE_MAX_LINES_LARGE else 1,
            overflow = TextOverflow.Ellipsis
        )
        if (detail != null && detail.preview.isNotEmpty()) {
            Text(
                text = detail.preview,
                style = Tokens.Typography.caption.style,
                color = Tokens.Text.secondary.color,
                maxLines = DETAIL_PREVIEW_MAX_LINES,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

@Composable
private fun NoteDetailMetaLine(date: String, tags: List<String>, stacked: Boolean) {
    if (stacked) {
        Column(verticalArrangement = Arrangement.spacedBy(DETAIL_STACK_SPACING)) {
            if (date.isNotEmpty()) {
                Text(
                    text = date,
                    style = Tokens.Typography.caption.style.copy(fontFeatureSettings = "tnum"),
                    color = Tokens.Text.tertiary.color,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            for (tag in tags) {
                DetailTagPill(tag = tag)
            }
        }
    } else {
        Row(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (date.isNotEmpty()) {
                Text(
                    text = date,
                    style = Tokens.Typography.caption.style.copy(fontFeatureSettings = "tnum"),
                    color = Tokens.Text.tertiary.color,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            for (tag in tags) {
                DetailTagPill(tag = tag)
            }
        }
    }
}

@Composable
private fun DetailTagPill(tag: String) {
    val ink = Tokens.Palette.color(value = null, tag = tag)
    val labelInk = Tokens.Palette.label(on = ink)
    Text(
        text = "#$tag",
        style = Tokens.Typography.caption.style,
        color = labelInk,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier =
            Modifier
                .background(
                    color = ink.copy(alpha = Tokens.Palette.chipFillAlpha),
                    shape = RoundedCornerShape(DETAIL_TAG_CORNER_RADIUS)
                )
                .padding(horizontal = DETAIL_TAG_HORIZONTAL_PADDING)
    )
}
