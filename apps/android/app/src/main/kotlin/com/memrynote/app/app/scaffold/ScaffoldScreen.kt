package com.memrynote.app.app.scaffold

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.memrynote.app.R

@Composable
fun ScaffoldScreen(state: ScaffoldState, syncEnvironmentName: String) {
    Scaffold(contentWindowInsets = WindowInsets.safeDrawing) { insets ->
        Column(
            modifier =
                Modifier
                    .fillMaxSize()
                    .testTag("scaffold.root")
                    .padding(insets)
                    .padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
            horizontalAlignment = Alignment.Start
        ) {
            Text(
                text = stringResource(R.string.app_name),
                style = MaterialTheme.typography.headlineMedium
            )
            val description =
                when (state) {
                    ScaffoldState.Loading -> stringResource(R.string.scaffold_core_loading)
                    is ScaffoldState.Ready -> stringResource(R.string.scaffold_core_version, state.coreVersion)
                    ScaffoldState.Failed -> stringResource(R.string.scaffold_core_failed)
                }
            Text(
                text = description,
                modifier = Modifier.testTag("scaffold.coreVersion")
            )
            Text(
                text = syncEnvironmentName,
                style = MaterialTheme.typography.labelMedium
            )
        }
    }
}
