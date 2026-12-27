package com.memrynote.app.design

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight

@OptIn(ExperimentalLayoutApi::class)
@Suppress("LongParameterList")
@Composable
fun TitleMenuHeader(
    title: String,
    subtitle: String,
    menuClickLabel: String,
    tag: String,
    modifier: Modifier = Modifier,
    showsMenu: Boolean = true,
    leading: (@Composable () -> Unit)? = null,
    accessory: (@Composable () -> Unit)? = null,
    menu: @Composable ColumnScope.(dismiss: () -> Unit) -> Unit = {}
) {
    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
    ) {
        TitleMenuTrigger(
            title = title,
            titleStyle = Tokens.Typography.screenTitle.style.copy(fontWeight = FontWeight.Bold),
            showsMenu = showsMenu,
            menuClickLabel = menuClickLabel,
            tag = tag,
            leading = leading,
            menu = menu
        )
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
            itemVerticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = subtitle,
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.tertiary.color,
                modifier = Modifier.testTag("$tag.subtitle")
            )
            if (accessory != null) {
                accessory()
            }
        }
    }
}

@Suppress("LongParameterList")
@Composable
fun TitleMenuAppBarTitle(
    title: String,
    menuClickLabel: String,
    tag: String,
    modifier: Modifier = Modifier,
    showsMenu: Boolean = true,
    leading: (@Composable () -> Unit)? = null,
    menu: @Composable ColumnScope.(dismiss: () -> Unit) -> Unit = {}
) {
    TitleMenuTrigger(
        title = title,
        titleStyle = MaterialTheme.typography.titleLarge,
        showsMenu = showsMenu,
        menuClickLabel = menuClickLabel,
        tag = tag,
        leading = leading,
        modifier = modifier,
        menu = menu
    )
}

@Suppress("LongParameterList")
@Composable
private fun TitleMenuTrigger(
    title: String,
    titleStyle: TextStyle,
    showsMenu: Boolean,
    menuClickLabel: String,
    tag: String,
    leading: (@Composable () -> Unit)?,
    modifier: Modifier = Modifier,
    menu: @Composable ColumnScope.(dismiss: () -> Unit) -> Unit
) {
    if (showsMenu) {
        TitleMenuButton(
            title = title,
            titleStyle = titleStyle,
            menuClickLabel = menuClickLabel,
            tag = tag,
            leading = leading,
            modifier = modifier,
            menu = menu
        )
    } else {
        Row(
            modifier = modifier,
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (leading != null) leading()
            Text(
                text = title,
                style = titleStyle,
                color = Tokens.Text.primary.color,
                modifier = Modifier.semantics { heading() }
            )
        }
    }
}

@Suppress("LongParameterList")
@Composable
private fun TitleMenuButton(
    title: String,
    titleStyle: TextStyle,
    menuClickLabel: String,
    tag: String,
    leading: (@Composable () -> Unit)?,
    modifier: Modifier = Modifier,
    menu: @Composable ColumnScope.(dismiss: () -> Unit) -> Unit
) {
    var expanded by remember { mutableStateOf(false) }

    Box(modifier = modifier) {
        Row(
            modifier =
                Modifier
                    .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                    .testTag("$tag.titleMenu")
                    .clickable(role = Role.Button, onClickLabel = menuClickLabel, onClick = { expanded = true })
                    .semantics(mergeDescendants = true) { heading() },
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (leading != null) leading()
            Text(
                text = title,
                style = titleStyle,
                color = Tokens.Text.primary.color,
                modifier = Modifier.weight(1f, fill = false)
            )
            Icon(
                imageVector = MemryIcons.arrowDown,
                contentDescription = null,
                tint = Tokens.Text.tertiary.color
            )
        }
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            containerColor = Tokens.Canvas.background.color
        ) {
            menu { expanded = false }
        }
    }
}
