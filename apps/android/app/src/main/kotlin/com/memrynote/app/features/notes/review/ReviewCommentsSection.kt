package com.memrynote.app.features.notes.review

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.core.CommentKind
import com.memrynote.core.ReviewComment

@Composable
fun ReviewCommentsSection(marks: List<ReviewComment>) {
    if (marks.isEmpty()) return
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)) {
        Text(
            stringResource(R.string.connections_review),
            style = Tokens.Typography.sectionTitle.style,
            color = Tokens.Text.secondary.color,
            modifier = Modifier.semantics { heading() }
        )
        for (mark in marks) ReviewCard(mark)
    }
}

@Composable
private fun ReviewCard(mark: ReviewComment) {
    val (icon, label) = when (mark.kind) {
        CommentKind.ADDITION -> MemryIcons.add to R.string.connections_addition
        CommentKind.DELETION -> MemryIcons.cancel to R.string.connections_deletion
        CommentKind.SUBSTITUTION -> MemryIcons.repeat to R.string.connections_substitution
        CommentKind.COMMENT -> MemryIcons.formatQuote to R.string.connections_comment
    }
    Row(
        Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}
            .background(Tokens.Canvas.surface.color, RoundedCornerShape(Tokens.Radius.card))
            .padding(Tokens.Space.medium),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Icon(icon, null, tint = Tokens.Text.secondary.color, modifier = Modifier.size(18.dp))
        Column(verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)) {
            Text(stringResource(label), style = Tokens.Typography.caption.style, color = Tokens.Text.secondary.color)
            if (mark.kind == CommentKind.SUBSTITUTION && !mark.originalText.isNullOrEmpty()) {
                Text(
                    mark.originalText.orEmpty(),
                    textDecoration = TextDecoration.LineThrough,
                    color = Tokens.Text.secondary.color
                )
            }
            Text(
                mark.visibleText,
                style = Tokens.Typography.body.style,
                color = Tokens.Text.primary.color,
                textDecoration = if (mark.kind == CommentKind.DELETION) TextDecoration.LineThrough else null
            )
            mark.body?.takeIf { it.isNotEmpty() }?.let {
                Text(it, style = Tokens.Typography.supporting.style, color = Tokens.Text.secondary.color)
            }
        }
    }
}
