package com.memrynote.app.features.auth

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.sp
import com.memrynote.app.R
import com.memrynote.app.design.BrandLockup
import com.memrynote.app.design.Tokens

private val LAUNCH_MARK_HEIGHT = 44.sp

@Composable
fun LaunchScreen(modifier: Modifier = Modifier) {
    Column(
        modifier =
            modifier
                .fillMaxSize()
                .background(Tokens.Canvas.background.color)
                .windowInsetsPadding(WindowInsets.safeDrawing)
                .testTag("auth.launch")
                .semantics(mergeDescendants = true) {},
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Spacer(modifier = Modifier.weight(1f))
        BrandLockup(
            markHeight = LAUNCH_MARK_HEIGHT,
            role = Tokens.Typography.sectionTitle
        )
        Spacer(modifier = Modifier.weight(1f))
        Text(
            text = stringResource(R.string.auth_launch_restoring),
            style = Tokens.Typography.caption.style,
            color = Tokens.Text.secondary.color,
            modifier = Modifier.padding(bottom = Tokens.Space.section)
        )
    }
}
