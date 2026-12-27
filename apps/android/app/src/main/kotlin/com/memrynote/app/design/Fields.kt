package com.memrynote.app.design

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.memrynote.app.R

private val UTILITY_LABEL_TRACKING = 1.sp
private val FIELD_GROUP_MIN_HEIGHT = 56.dp
private const val FIELD_LABEL_LINE_HEIGHT_FACTOR = 1.15f

@Suppress("LongParameterList")
@Composable
fun MemryTextField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    placeholder: String? = null,
    supportingText: String? = null,
    isError: Boolean = false,
    enabled: Boolean = true,
    readOnly: Boolean = false,
    singleLine: Boolean = true,
    minLines: Int = 1,
    maxLines: Int = if (singleLine) 1 else Int.MAX_VALUE,
    textStyle: TextStyle = Tokens.Typography.body.style,
    leadingIcon: (@Composable () -> Unit)? = null,
    trailingIcon: (@Composable () -> Unit)? = null,
    visualTransformation: VisualTransformation = VisualTransformation.None,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default
) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        modifier = modifier.fillMaxWidth().heightIn(min = Tokens.Size.minimumHitArea),
        enabled = enabled,
        readOnly = readOnly,
        textStyle = textStyle,
        label = {
            val base = LocalTextStyle.current
            Text(
                text = label,
                style = base.copy(lineHeight = base.fontSize * FIELD_LABEL_LINE_HEIGHT_FACTOR)
            )
        },
        placeholder = placeholder?.let { hint -> { Text(text = hint) } },
        supportingText = supportingText?.let { message -> { Text(text = message) } },
        isError = isError,
        singleLine = singleLine,
        minLines = minLines,
        maxLines = maxLines,
        leadingIcon = leadingIcon,
        trailingIcon = trailingIcon,
        visualTransformation = visualTransformation,
        keyboardOptions = keyboardOptions,
        keyboardActions = keyboardActions,
        shape = RoundedCornerShape(Tokens.Radius.card),
        colors =
            OutlinedTextFieldDefaults.colors(
                focusedTextColor = Tokens.Text.primary.color,
                unfocusedTextColor = Tokens.Text.primary.color,
                disabledTextColor = Tokens.Text.secondary.color,
                errorTextColor = Tokens.Text.primary.color,
                focusedContainerColor = Tokens.Canvas.background.color,
                unfocusedContainerColor = Tokens.Canvas.background.color,
                disabledContainerColor = Tokens.Canvas.surface.color,
                errorContainerColor = Tokens.Canvas.background.color,
                cursorColor = Tokens.Text.primary.color,
                errorCursorColor = Tokens.Interaction.destructive.color,
                focusedBorderColor = Tokens.Line.focus.color,
                unfocusedBorderColor = Tokens.Line.border.color,
                disabledBorderColor = Tokens.Line.border.color,
                errorBorderColor = Tokens.Interaction.destructive.color,
                focusedLabelColor = Tokens.Text.secondary.color,
                unfocusedLabelColor = Tokens.Text.secondary.color,
                disabledLabelColor = Tokens.Text.tertiary.color,
                errorLabelColor = Tokens.Interaction.destructive.color,
                focusedPlaceholderColor = Tokens.Text.tertiary.color,
                unfocusedPlaceholderColor = Tokens.Text.tertiary.color,
                focusedSupportingTextColor = Tokens.Text.secondary.color,
                unfocusedSupportingTextColor = Tokens.Text.secondary.color,
                errorSupportingTextColor = Tokens.Interaction.destructive.color
            )
    )
}

@Composable
fun FieldGroup(label: String, modifier: Modifier = Modifier, content: @Composable BoxScope.() -> Unit) {
    val locale = LocalLocale.current.platformLocale
    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Text(
            text = label.uppercase(locale),
            style = Tokens.Typography.caption.style.copy(letterSpacing = UTILITY_LABEL_TRACKING),
            color = Tokens.Text.secondary.color
        )
        Box(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = FIELD_GROUP_MIN_HEIGHT)
                    .border(
                        width = Tokens.Size.hairline,
                        color = Tokens.Line.border.color,
                        shape = RoundedCornerShape(Tokens.Radius.card)
                    )
                    .padding(horizontal = Tokens.Space.inset, vertical = Tokens.Space.small),
            contentAlignment = Alignment.CenterStart
        ) {
            ProvideTextStyle(Tokens.Typography.body.style.copy(color = Tokens.Text.primary.color)) {
                content()
            }
        }
    }
}

@Composable
fun OrDivider(modifier: Modifier = Modifier) {
    Row(
        modifier =
            modifier
                .fillMaxWidth()
                .padding(vertical = Tokens.Space.small)
                .clearAndSetSemantics { hideFromAccessibility() },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
    ) {
        HorizontalDivider(
            modifier = Modifier.weight(1f),
            thickness = Tokens.Size.hairline,
            color = Tokens.Line.border.color
        )
        Text(
            text = stringResource(R.string.design_or),
            style = Tokens.Typography.caption.style.copy(letterSpacing = UTILITY_LABEL_TRACKING),
            color = Tokens.Text.secondary.color
        )
        HorizontalDivider(
            modifier = Modifier.weight(1f),
            thickness = Tokens.Size.hairline,
            color = Tokens.Line.border.color
        )
    }
}
