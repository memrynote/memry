package com.memrynote.app.features.notes.blocks

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.core.Block

private const val LABEL_WEIGHT = 4f

enum class ReadwiseMarker(val nameInFile: String, val label: Int) {
    START("readwise:start", R.string.connections_readwise_start),
    END("readwise:end", R.string.connections_readwise_end),
    DAY_START("readwise-day:start", R.string.connections_day_start),
    DAY_END("readwise-day:end", R.string.connections_day_end);

    companion object {
        fun of(block: Block): ReadwiseMarker? {
            val node = block.inline.filterNot { it.text.isBlank() && it.marks.isEmpty() }.singleOrNull()
            val source = node?.markAttrs?.get("htmlComment.source")?.trim().orEmpty()
            val comment = source.startsWith("<!--") && source.endsWith("-->")
            val valid = block.kind == "paragraph" && node != null && "htmlComment" in node.marks
            if (!comment || !valid) return null
            val name = source.removeSurrounding("<!--", "-->").trim().takeWhile { !it.isWhitespace() }
            return entries.firstOrNull { it.nameInFile == name }
        }
    }
}

@Composable
internal fun ReadwiseDivider(marker: ReadwiseMarker) {
    val color = Tokens.Text.tertiary.color
    Row(
        Modifier.fillMaxWidth().padding(vertical = Tokens.Space.small),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        HorizontalDivider(Modifier.weight(1f), color = color)
        Icon(MemryIcons.journal, null, tint = color, modifier = Modifier.size(18.dp))
        Text(
            stringResource(marker.label),
            textAlign = TextAlign.Center,
            color = color,
            style = Tokens.Typography.caption.style,
            modifier = Modifier.weight(LABEL_WEIGHT, fill = false)
        )
        HorizontalDivider(Modifier.weight(1f), color = color)
    }
}
