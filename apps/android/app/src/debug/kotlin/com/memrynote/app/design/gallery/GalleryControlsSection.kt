package com.memrynote.app.design.gallery

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import com.memrynote.app.design.FloatingAddButton
import com.memrynote.app.design.MemryDefaults
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens

@Composable
internal fun GalleryControlsSection() {
    var selectedTab by remember { mutableIntStateOf(0) }
    var addCount by remember { mutableIntStateOf(0) }

    Scaffold(
        contentWindowInsets = WindowInsets.safeDrawing,
        containerColor = Tokens.Canvas.background.color,
        floatingActionButton = {
            FloatingAddButton(
                label = "New item",
                clickLabel = "Create a new item",
                tag = "gallery.controls.fab",
                onClick = { addCount += 1 }
            )
        },
        bottomBar = { GalleryControlsNavBar(selectedTab = selectedTab, onSelect = { selectedTab = it }) }
    ) { insets ->
        GalleryControlsBody(addCount = addCount, modifier = Modifier.padding(insets))
    }
}

@Composable
private fun GalleryControlsNavBar(selectedTab: Int, onSelect: (Int) -> Unit) {
    NavigationBar(containerColor = Tokens.Canvas.surface.color) {
        val tabs =
            listOf(
                "Notes" to MemryIcons.folder,
                "Tasks" to MemryIcons.checkCircle,
                "Inbox" to MemryIcons.schedule
            )
        tabs.forEachIndexed { index, (label, icon) ->
            NavigationBarItem(
                selected = selectedTab == index,
                onClick = { onSelect(index) },
                icon = { Icon(imageVector = icon, contentDescription = null) },
                label = { Text(text = label) },
                colors = MemryDefaults.navigationBarItemColors()
            )
        }
    }
}

@Composable
private fun GalleryControlsBody(addCount: Int, modifier: Modifier = Modifier) {
    var switchOn by remember { mutableStateOf(true) }
    var checked by remember { mutableStateOf(true) }
    var selectedRadio by remember { mutableIntStateOf(0) }
    var sliderValue by remember { mutableFloatStateOf(0.6f) }

    Column(
        modifier =
            modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.inset),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.inset)
    ) {
        Text(
            text = "Material 3 controls",
            style = Tokens.Typography.screenTitle.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.semantics { heading() }
        )
        Text(
            text = "FAB taps: $addCount",
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color
        )
        GalleryToggleControls(
            switchOn = switchOn,
            onSwitchChange = { switchOn = it },
            checked = checked,
            onCheckedChange = { checked = it }
        )
        GalleryRadioControls(selectedRadio = selectedRadio, onSelect = { selectedRadio = it })
        Slider(
            value = sliderValue,
            onValueChange = { sliderValue = it },
            colors = MemryDefaults.sliderColors(),
            modifier = Modifier.fillMaxWidth().testTag("gallery.controls.slider")
        )
    }
}

@Composable
private fun GalleryToggleControls(
    switchOn: Boolean,
    onSwitchChange: (Boolean) -> Unit,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit
) {
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .sizeIn(minHeight = Tokens.Size.minimumHitArea)
                .toggleable(
                    value = switchOn,
                    role = Role.Switch,
                    onValueChange = onSwitchChange
                )
                .testTag("gallery.controls.switch"),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = "Sync over cellular",
            style = Tokens.Typography.body.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.weight(1f)
        )
        Switch(
            checked = switchOn,
            onCheckedChange = null,
            colors = MemryDefaults.switchColors()
        )
    }
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .sizeIn(minHeight = Tokens.Size.minimumHitArea)
                .toggleable(
                    value = checked,
                    role = Role.Checkbox,
                    onValueChange = onCheckedChange
                )
                .testTag("gallery.controls.checkbox"),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Checkbox(
            checked = checked,
            onCheckedChange = null,
            colors = MemryDefaults.checkboxColors()
        )
        Text(
            text = "Show completed tasks",
            style = Tokens.Typography.body.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.weight(1f)
        )
    }
}

@Composable
private fun GalleryRadioControls(selectedRadio: Int, onSelect: (Int) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)) {
        for (index in 0..1) {
            Row(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .sizeIn(minHeight = Tokens.Size.minimumHitArea)
                        .selectable(
                            selected = selectedRadio == index,
                            role = Role.RadioButton,
                            onClick = { onSelect(index) }
                        ),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                verticalAlignment = Alignment.CenterVertically
            ) {
                RadioButton(
                    selected = selectedRadio == index,
                    onClick = null,
                    colors = MemryDefaults.radioButtonColors()
                )
                Text(
                    text = if (index == 0) "Option A" else "Option B",
                    style = Tokens.Typography.body.style,
                    color = Tokens.Text.primary.color
                )
            }
        }
    }
}
