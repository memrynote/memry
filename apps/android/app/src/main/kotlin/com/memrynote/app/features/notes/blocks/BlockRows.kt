package com.memrynote.app.features.notes.blocks

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.LocalMemryDark
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens

private val QUOTE_BAR_WIDTH = 3.dp
private val CALLOUT_BAR_WIDTH = 3.dp
private val ROW_ICON_SIZE = 18.dp
private val TOGGLE_CHEVRON_SIZE = 16.dp

@Suppress("LongParameterList")
@Composable
fun MarkerRow(
    row: NoteBlockRow,
    marker: String,
    text: AnnotatedString,
    style: TextStyle,
    align: TextAlign,
    ctx: BlockContext,
    modifier: Modifier = Modifier
) {
    val itemDesc =
        if (marker.endsWith('.')) {
            stringResource(R.string.notes_list_item_position, marker.dropLast(1))
        } else {
            ""
        }
    Row(
        modifier =
            modifier
                .fillMaxWidth()
                .semantics(mergeDescendants = true) {
                    if (itemDesc.isNotEmpty()) stateDescription = itemDesc
                },
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.Top
    ) {
        Text(
            text = marker,
            style = Tokens.Typography.body.style,
            color = Tokens.Text.secondary.color,
            textAlign = TextAlign.End,
            modifier = Modifier.widthIn(min = Tokens.Space.inset)
        )
        ctx.textSlot.Text(
            row = row,
            text = text,
            style = style,
            align = align,
            modifier = Modifier.weight(1f)
        )
    }
}

@Suppress("LongParameterList")
@Composable
fun CheckRow(
    row: NoteBlockRow,
    isChecked: Boolean,
    isCanceled: Boolean,
    text: AnnotatedString,
    style: TextStyle,
    align: TextAlign,
    ctx: BlockContext,
    modifier: Modifier = Modifier,
    onToggle: (() -> Unit)? = null
) {
    val stateLabel =
        when {
            isCanceled -> stringResource(R.string.notes_checklist_canceled)
            isChecked -> stringResource(R.string.notes_checklist_done)
            else -> stringResource(R.string.notes_checklist_not_done)
        }
    val icon =
        when {
            isCanceled -> MemryIcons.checkboxCanceled
            isChecked -> MemryIcons.checkboxChecked
            else -> MemryIcons.checkboxUnchecked
        }
    val iconTint = if (isChecked || isCanceled) Tokens.Text.secondary.color else Tokens.Line.focus.color
    val textStyle =
        style.copy(
            color = if (isCanceled) Tokens.Text.secondary.color else style.color,
            textDecoration =
                if (isChecked || isCanceled) {
                    TextDecoration.LineThrough
                } else {
                    style.textDecoration
                }
        )

    Row(
        modifier =
            modifier
                .fillMaxWidth()
                .then(
                    if (onToggle != null) {
                        Modifier.clickable(role = Role.Checkbox, onClick = onToggle)
                    } else {
                        Modifier
                    }
                )
                .semantics(mergeDescendants = true) {
                    stateDescription = stateLabel
                },
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.Top
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = iconTint,
            modifier = Modifier.padding(top = Tokens.Space.tight).size(ROW_ICON_SIZE)
        )
        ctx.textSlot.Text(
            row = row,
            text = text,
            style = textStyle,
            align = align,
            modifier = Modifier.weight(1f)
        )
    }
}

@Suppress("LongParameterList")
@Composable
fun ToggleRow(
    row: NoteBlockRow,
    isOpen: Boolean,
    text: AnnotatedString,
    style: TextStyle,
    align: TextAlign,
    ctx: BlockContext,
    modifier: Modifier = Modifier,
    onToggle: (() -> Unit)? = null
) {
    val stateLabel =
        if (isOpen) {
            stringResource(R.string.notes_state_expanded)
        } else {
            stringResource(R.string.notes_state_collapsed)
        }
    val actionLabel =
        if (isOpen) {
            stringResource(R.string.notes_toggle_hide_contents)
        } else {
            stringResource(R.string.notes_toggle_show_contents)
        }
    Row(
        modifier =
            modifier
                .fillMaxWidth()
                .sizeIn(minHeight = Tokens.Size.minimumHitArea)
                .then(
                    if (onToggle != null) {
                        Modifier
                            .clickable(role = Role.Button, onClick = onToggle)
                            .semantics(mergeDescendants = true) {
                                stateDescription = stateLabel
                                onClick(label = actionLabel, action = null)
                            }
                    } else {
                        Modifier.semantics(mergeDescendants = true) {
                            stateDescription = stateLabel
                        }
                    }
                )
                .testTag("note.toggle.${row.block.id ?: row.index}"),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            imageVector = if (isOpen) MemryIcons.arrowDown else MemryIcons.chevronForward,
            contentDescription = null,
            tint = Tokens.Text.secondary.color,
            modifier = Modifier.widthIn(min = Tokens.Space.inset).size(TOGGLE_CHEVRON_SIZE)
        )
        ctx.textSlot.Text(
            row = row,
            text = text,
            style = style,
            align = align,
            modifier = Modifier.weight(1f)
        )
    }
}

@Suppress("LongParameterList")
@Composable
fun QuoteRow(
    row: NoteBlockRow,
    text: AnnotatedString,
    style: TextStyle,
    align: TextAlign,
    ctx: BlockContext,
    modifier: Modifier = Modifier
) {
    val quoteStyle =
        if (style.color == Color.Unspecified) {
            style.copy(color = Tokens.Text.secondary.color)
        } else {
            style
        }
    Row(
        modifier = modifier.fillMaxWidth().height(IntrinsicSize.Min),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.medium),
        verticalAlignment = Alignment.Top
    ) {
        Box(
            modifier =
                Modifier
                    .width(QUOTE_BAR_WIDTH)
                    .fillMaxHeight()
                    .background(Tokens.Line.border.color)
        )
        ctx.textSlot.Text(
            row = row,
            text = text,
            style = quoteStyle,
            align = align,
            modifier = Modifier.weight(1f)
        )
    }
}

@Suppress("LongParameterList")
@Composable
fun CalloutRow(
    row: NoteBlockRow,
    type: String?,
    text: AnnotatedString,
    style: TextStyle,
    align: TextAlign,
    ctx: BlockContext,
    modifier: Modifier = Modifier
) {
    val kind = CalloutKind.named(type)
    val ink = (Tokens.Content.ink(kind.hue) ?: Tokens.Text.secondary).color
    val fill = (Tokens.Content.fill(kind.hue) ?: Tokens.Canvas.surface).color
    val calloutLabel = stringResource(R.string.notes_callout_a11y, stringResource(kind.nameRes))
    val shape = RoundedCornerShape(Tokens.Radius.control)

    Row(
        modifier =
            modifier
                .fillMaxWidth()
                .height(IntrinsicSize.Min)
                .clip(shape)
                .background(fill)
    ) {
        Box(
            modifier =
                Modifier
                    .width(CALLOUT_BAR_WIDTH)
                    .fillMaxHeight()
                    .background(ink)
        )
        Row(
            modifier = Modifier.weight(1f).padding(Tokens.Space.inset),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.medium),
            verticalAlignment = Alignment.Top
        ) {
            Icon(
                imageVector = kind.icon(),
                contentDescription = calloutLabel,
                tint = ink,
                modifier = Modifier.padding(top = Tokens.Space.tight).size(ROW_ICON_SIZE)
            )
            ctx.textSlot.Text(
                row = row,
                text = text,
                style = style,
                align = align,
                modifier = Modifier.weight(1f)
            )
        }
    }
}

@Composable
fun CodeRow(row: NoteBlockRow, language: String?, text: String, ctx: BlockContext, modifier: Modifier = Modifier) {
    val dark = LocalMemryDark.current
    val styled = remember(text, language, dark, ctx.codeStyler) { ctx.codeStyler(text, language, dark) }
    CodeRow(language, modifier) {
        ctx.textSlot.Text(
            row = row,
            text = styled,
            style = Tokens.Typography.recoveryMaterial.style.copy(color = Tokens.Text.primary.color),
            align = TextAlign.Start,
            modifier = Modifier
        )
    }
}

@Composable
internal fun CodeRow(language: String?, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    val shape = RoundedCornerShape(Tokens.Radius.card)
    Column(
        modifier =
            modifier
                .fillMaxWidth()
                .clip(shape)
                .background(Tokens.Canvas.surface.color)
                .padding(Tokens.Space.inset),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        if (!language.isNullOrEmpty()) {
            Text(
                text = language,
                style = Tokens.Typography.technicalCaption.style,
                color = Tokens.Text.secondary.color
            )
        }
        Box(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
            SelectionContainer {
                content()
            }
        }
    }
}

@Composable
fun BlockPlaceholderRow(label: String, modifier: Modifier = Modifier, detail: String? = null) {
    val shape = RoundedCornerShape(Tokens.Radius.card)
    val a11y = if (detail != null) "$label, $detail" else label
    Column(
        modifier =
            modifier
                .fillMaxWidth()
                .clip(shape)
                .background(Tokens.Canvas.surface.color)
                .border(Tokens.Size.hairline, Tokens.Line.border.color, shape)
                .padding(Tokens.Space.inset)
                .semantics(mergeDescendants = true) { contentDescription = a11y },
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
    ) {
        Text(
            text = label,
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.primary.color
        )
        if (!detail.isNullOrEmpty()) {
            Text(
                text = detail,
                style = Tokens.Typography.caption.style,
                color = Tokens.Text.secondary.color
            )
        }
    }
}
