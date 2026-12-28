package com.memrynote.app.core

import android.content.Context

class ThisDevice(val isTablet: Boolean) {
    constructor(context: Context) : this(
        isTablet = context.resources.configuration.smallestScreenWidthDp >= TABLET_MIN_WIDTH_DP
    )

    companion object {
        private const val TABLET_MIN_WIDTH_DP = 600
    }
}
