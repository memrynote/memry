package com.memrynote.app.design

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import com.memrynote.app.R

class CascadingMenuScope {
    internal val pages = LinkedHashMap<String, CascadingMenuPage>()

    fun page(id: String, title: String? = null, build: CascadingMenuPageScope.() -> Unit) {
        val pageScope = CascadingMenuPageScope()
        pageScope.build()
        pages[id] = CascadingMenuPage(id = id, title = title, entries = pageScope.entries.toList())
    }
}

class CascadingMenuPageScope {
    internal val entries = ArrayList<CascadingMenuEntry>()

    @Suppress("LongParameterList")
    fun item(
        label: String,
        value: String? = null,
        icon: ImageVector? = null,
        selected: Boolean = false,
        destructive: Boolean = false,
        enabled: Boolean = true,
        opens: String? = null,
        testTag: String? = null,
        onClick: (() -> Unit)? = null
    ) {
        entries.add(
            CascadingMenuEntry.Action(
                label = label,
                value = value,
                icon = icon,
                selected = selected,
                destructive = destructive,
                enabled = enabled,
                opens = opens,
                testTag = testTag,
                onClick = onClick
            )
        )
    }

    @Suppress("LongParameterList")
    fun toggle(
        label: String,
        checked: Boolean,
        enabled: Boolean = true,
        testTag: String? = null,
        onCheckedChange: (Boolean) -> Unit
    ) {
        entries.add(
            CascadingMenuEntry.Toggle(
                label = label,
                checked = checked,
                enabled = enabled,
                testTag = testTag,
                onCheckedChange = onCheckedChange
            )
        )
    }

    fun divider() {
        entries.add(CascadingMenuEntry.Divider)
    }
}

internal data class CascadingMenuPage(val id: String, val title: String?, val entries: List<CascadingMenuEntry>)

internal sealed interface CascadingMenuEntry {
    data class Action(
        val label: String,
        val value: String?,
        val icon: ImageVector?,
        val selected: Boolean,
        val destructive: Boolean,
        val enabled: Boolean,
        val opens: String?,
        val testTag: String?,
        val onClick: (() -> Unit)?
    ) : CascadingMenuEntry

    data class Toggle(
        val label: String,
        val checked: Boolean,
        val enabled: Boolean,
        val testTag: String?,
        val onCheckedChange: (Boolean) -> Unit
    ) : CascadingMenuEntry

    data object Divider : CascadingMenuEntry
}

/**
 * Multi-page Material 3 [DropdownMenu] adapting nested submenus: navigating to
 * a sub-page shows a back header; picking an action closes the menu.
 */
@Composable
fun CascadingMenu(
    expanded: Boolean,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    rootPageId: String = "root",
    build: CascadingMenuScope.() -> Unit
) {
    var pageStack by remember { mutableStateOf(listOf(rootPageId)) }
    LaunchedEffect(expanded) {
        if (!expanded) {
            pageStack = listOf(rootPageId)
        }
    }
    val scope = CascadingMenuScope().apply(build)
    val currentId = pageStack.lastOrNull() ?: rootPageId
    val page = scope.pages[currentId] ?: scope.pages[rootPageId]

    DropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismiss,
        modifier = modifier,
        containerColor = Tokens.Canvas.background.color
    ) {
        if (page == null) return@DropdownMenu
        if (pageStack.size > 1) {
            DropdownMenuItem(
                text = {
                    Text(
                        text = page.title ?: stringResource(R.string.design_back),
                        style = Tokens.Typography.label.style,
                        color = Tokens.Text.secondary.color,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                },
                leadingIcon = {
                    Icon(
                        imageVector = MemryIcons.back,
                        contentDescription = stringResource(R.string.design_back),
                        tint = Tokens.Text.secondary.color
                    )
                },
                onClick = { pageStack = pageStack.dropLast(1) },
                modifier = Modifier.testTag("menu.back")
            )
            HorizontalDivider(color = Tokens.Line.border.color)
        }
        for (entry in page.entries) {
            CascadingMenuEntryView(
                entry = entry,
                onOpenPage = { next -> pageStack = pageStack + next },
                onDismiss = onDismiss
            )
        }
    }
}

@Suppress("LongMethod")
@Composable
private fun CascadingMenuEntryView(entry: CascadingMenuEntry, onOpenPage: (String) -> Unit, onDismiss: () -> Unit) {
    when (entry) {
        CascadingMenuEntry.Divider -> HorizontalDivider(color = Tokens.Line.border.color)

        is CascadingMenuEntry.Toggle -> {
            DropdownMenuItem(
                text = {
                    Text(
                        text = entry.label,
                        style = Tokens.Typography.body.style,
                        color = Tokens.Text.primary.color,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis
                    )
                },
                trailingIcon = {
                    Checkbox(
                        checked = entry.checked,
                        onCheckedChange = null,
                        colors = MemryDefaults.checkboxColors()
                    )
                },
                enabled = entry.enabled,
                onClick = {
                    entry.onCheckedChange(!entry.checked)
                    onDismiss()
                },
                modifier = entry.testTag?.let { Modifier.testTag(it) } ?: Modifier
            )
        }

        is CascadingMenuEntry.Action -> {
            val contentTint =
                actionColor(destructive = entry.destructive, enabled = entry.enabled)
            DropdownMenuItem(
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight / 2)) {
                        Text(
                            text = entry.label,
                            style = Tokens.Typography.body.style,
                            color = contentTint,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis
                        )
                        if (entry.value != null) {
                            Text(
                                text = entry.value,
                                style = Tokens.Typography.caption.style,
                                color = Tokens.Text.tertiary.color,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                },
                leadingIcon =
                    entry.icon?.let { icon ->
                        {
                            Icon(
                                imageVector = icon,
                                contentDescription = null,
                                tint = contentTint
                            )
                        }
                    },
                trailingIcon = trailingIconFor(entry),
                enabled = entry.enabled,
                onClick = {
                    if (entry.opens != null) {
                        onOpenPage(entry.opens)
                    } else {
                        entry.onClick?.invoke()
                        onDismiss()
                    }
                },
                modifier = entry.testTag?.let { Modifier.testTag(it) } ?: Modifier
            )
        }
    }
}

@Composable
private fun actionColor(destructive: Boolean, enabled: Boolean): Color = when {
    !enabled -> Tokens.Text.tertiary.color
    destructive -> Tokens.Interaction.destructive.color
    else -> Tokens.Text.primary.color
}

@Composable
private fun trailingIconFor(entry: CascadingMenuEntry.Action): (@Composable () -> Unit)? = when {
    entry.opens != null -> {
        {
            Row(
                modifier = Modifier.padding(start = Tokens.Space.small),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    imageVector = MemryIcons.chevronForward,
                    contentDescription = null,
                    tint = Tokens.Text.tertiary.color
                )
            }
        }
    }

    entry.selected -> {
        {
            Icon(
                imageVector = MemryIcons.check,
                contentDescription = null,
                tint = Tokens.Text.primary.color
            )
        }
    }

    else -> null
}
