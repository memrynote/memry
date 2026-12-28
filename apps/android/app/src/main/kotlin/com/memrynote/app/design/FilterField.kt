package com.memrynote.app.design

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import com.memrynote.app.R

@Composable
fun FilterField(query: String, onQueryChange: (String) -> Unit, placeholder: String, modifier: Modifier = Modifier) {
    MemryTextField(
        value = query,
        onValueChange = onQueryChange,
        label = placeholder,
        placeholder = placeholder,
        singleLine = true,
        modifier = modifier.fillMaxWidth(),
        leadingIcon = {
            Icon(
                imageVector = MemryIcons.search,
                contentDescription = null,
                tint = Tokens.Text.secondary.color
            )
        },
        trailingIcon =
            if (query.isNotEmpty()) {
                {
                    IconButton(
                        onClick = { onQueryChange("") },
                        modifier =
                            Modifier.sizeIn(
                                minWidth = Tokens.Size.minimumHitArea,
                                minHeight = Tokens.Size.minimumHitArea
                            )
                    ) {
                        Icon(
                            imageVector = MemryIcons.close,
                            contentDescription = stringResource(R.string.design_emoji_clear_search),
                            tint = Tokens.Text.secondary.color
                        )
                    }
                }
            } else {
                null
            }
    )
}
