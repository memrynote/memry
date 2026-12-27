package com.memrynote.app.design

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.vector.ImageVector
import com.memrynote.app.core.ThisDevice

object ThisDeviceIcons {
    @Composable
    fun device(device: ThisDevice): ImageVector = if (device.isTablet) MemryIcons.tablet else MemryIcons.phone

    @Composable
    fun off(device: ThisDevice): ImageVector = if (device.isTablet) MemryIcons.tabletOff else MemryIcons.phoneOff

    @Composable
    fun withComputer(device: ThisDevice): ImageVector =
        if (device.isTablet) MemryIcons.tabletWithComputer else MemryIcons.phoneWithComputer
}
