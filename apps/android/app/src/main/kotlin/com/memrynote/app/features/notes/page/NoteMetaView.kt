@file:Suppress("MatchingDeclarationName")

package com.memrynote.app.features.notes.page

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import com.memrynote.app.R
import com.memrynote.app.design.Tokens
import com.memrynote.core.NoteMetadata
import com.memrynote.core.NoteProperty
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull

object NotePropertyValue {
    const val EMPTY_DASH = "\u2014"
    private val json = Json { ignoreUnknownKeys = true }

    fun display(property: NoteProperty, yesLabel: String = "Yes", noLabel: String = "No"): String {
        val element =
            try {
                json.parseToJsonElement(property.valueJson)
            } catch (_: SerializationException) {
                null
            } catch (_: IllegalArgumentException) {
                null
            }
        return when (element) {
            null -> property.valueJson
            JsonNull -> EMPTY_DASH
            is JsonPrimitive -> formatPrimitive(element, yesLabel, noLabel)
            is JsonArray -> formatArray(element)
            is JsonObject -> property.valueJson
        }
    }

    private fun formatPrimitive(element: JsonPrimitive, yesLabel: String, noLabel: String): String {
        if (element.isString) return element.content
        val boolVal = element.booleanOrNull
        return if (boolVal != null) {
            if (boolVal) yesLabel else noLabel
        } else {
            element.content
        }
    }

    private fun formatArray(element: JsonArray): String {
        val items =
            element.mapNotNull { item ->
                (item as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            }
        return if (items.isEmpty()) EMPTY_DASH else items.joinToString(separator = ", ")
    }
}

@Composable
fun NoteMetaView(metadata: NoteMetadata, modifier: Modifier = Modifier, onOpenTag: ((String) -> Unit)? = null) {
    if (metadata.tags.isEmpty() && metadata.properties.isEmpty()) return
    Column(
        modifier = modifier.fillMaxWidth().testTag("note.meta"),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
    ) {
        if (metadata.tags.isNotEmpty()) {
            NoteMetaTagsRow(tags = metadata.tags, onOpenTag = onOpenTag)
        }
        if (metadata.properties.isNotEmpty()) {
            NoteMetaPropertiesList(properties = metadata.properties)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun NoteMetaTagsRow(tags: List<String>, onOpenTag: ((String) -> Unit)?) {
    val tagsLabel = stringResource(R.string.notes_section_tags)
    val joined = tags.joinToString(separator = ", ")
    FlowRow(
        modifier =
            Modifier
                .fillMaxWidth()
                .semantics(mergeDescendants = true) {
                    contentDescription = tagsLabel
                    stateDescription = joined
                },
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        for (tag in tags) {
            Text(
                text = tag,
                style = Tokens.Typography.caption.style,
                color = Tokens.Text.secondary.color,
                modifier =
                    Modifier
                        .clip(RoundedCornerShape(Tokens.Radius.control))
                        .background(Tokens.Canvas.surface.color)
                        .then(
                            if (onOpenTag != null) {
                                Modifier.clickable(role = Role.Button) { onOpenTag(tag) }
                            } else {
                                Modifier
                            }
                        )
                        .padding(horizontal = Tokens.Space.small, vertical = Tokens.Space.tight)
            )
        }
    }
}

@Composable
private fun NoteMetaPropertiesList(properties: List<NoteProperty>) {
    val yesLabel = stringResource(R.string.notes_property_yes)
    val noLabel = stringResource(R.string.notes_property_no)
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        for (property in properties) {
            Column(
                modifier = Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
                verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
            ) {
                Text(
                    text = property.name,
                    style = Tokens.Typography.label.style,
                    color = Tokens.Text.secondary.color
                )
                Text(
                    text = NotePropertyValue.display(property, yesLabel = yesLabel, noLabel = noLabel),
                    style = Tokens.Typography.body.style,
                    color = Tokens.Text.primary.color
                )
            }
        }
    }
}
