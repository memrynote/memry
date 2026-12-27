package com.memrynote.app.features.unlock

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.PersistableBundle
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.app.SecureWindow
import com.memrynote.app.design.MemryButton
import com.memrynote.app.design.MemryButtonKind
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.measuredColumn

private val WORD_NUMBER_WIDTH = 24.dp
private val MARKED_WORD_BORDER_WIDTH = 2.dp
private val MARKED_WORD_ICON_SIZE = 16.dp
private const val LEGACY_EXTRA_IS_SENSITIVE = "android.content.extra.IS_SENSITIVE"

@Composable
fun PhraseScreen(words: List<String>, deviceNoun: String, onWrittenDown: () -> Unit, modifier: Modifier = Modifier) {
    SecureWindow()
    val context = LocalContext.current
    var didCopy by remember(words) { mutableStateOf(false) }
    val scrollState = rememberScrollState()
    val half = (words.size + 1) / 2
    val leftColumn = words.take(half)
    val rightColumn = words.drop(half)

    Box(
        modifier =
            modifier
                .fillMaxSize()
                .background(Tokens.Canvas.background.color)
                .verticalScroll(scrollState)
                .testTag("setup.phrase")
    ) {
        Column(
            modifier =
                Modifier
                    .measuredColumn(Tokens.Size.form)
                    .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.inset),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.inset)
        ) {
            PhraseScreenHeader()
            Row(
                modifier = Modifier.fillMaxWidth().testTag("setup.phrase.columns"),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Space.medium),
                verticalAlignment = Alignment.Top
            ) {
                WordColumn(words = leftColumn, startIndex = 0, modifier = Modifier.weight(1f))
                WordColumn(words = rightColumn, startIndex = half, modifier = Modifier.weight(1f))
            }
            PhraseCopySection(
                didCopy = didCopy,
                deviceNoun = deviceNoun,
                onCopy = {
                    copySensitivePhrase(context, words.joinToString(" "))
                    didCopy = true
                }
            )
            MemryButton(
                kind = MemryButtonKind.PRIMARY,
                onClick = onWrittenDown,
                modifier = Modifier.testTag("setup.phrase.writtenDown")
            ) {
                Text(text = stringResource(R.string.unlock_setup_written_down))
            }
        }
    }
}

@Composable
private fun PhraseScreenHeader() {
    Column(
        modifier = Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Text(
            text = stringResource(R.string.unlock_setup_phrase_title),
            style = Tokens.Typography.sectionTitle.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.semantics { heading() }
        )
        Text(
            text = stringResource(R.string.unlock_setup_phrase_detail),
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color
        )
    }
}

@Composable
private fun PhraseCopySection(didCopy: Boolean, deviceNoun: String, onCopy: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        MemryButton(
            kind = MemryButtonKind.SECONDARY,
            onClick = onCopy,
            modifier = Modifier.testTag("setup.phrase.copy")
        ) {
            Icon(
                imageVector = if (didCopy) MemryIcons.check else MemryIcons.copy,
                contentDescription = null
            )
            Spacer(modifier = Modifier.width(Tokens.Space.small))
            Text(
                text =
                    if (didCopy) {
                        stringResource(R.string.unlock_setup_copied)
                    } else {
                        stringResource(R.string.unlock_setup_copy)
                    }
            )
        }
        Text(
            text = stringResource(R.string.unlock_setup_copy_caveat, deviceNoun),
            style = Tokens.Typography.caption.style,
            color = Tokens.Text.secondary.color
        )
    }
}

@Composable
private fun WordColumn(words: List<String>, startIndex: Int, modifier: Modifier = Modifier) {
    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
    ) {
        words.forEachIndexed { offset, word ->
            WordLine(number = startIndex + offset + 1, word = word)
        }
    }
}

@Composable
private fun WordLine(number: Int, word: String) {
    val spoken = stringResource(R.string.unlock_setup_word_a11y, number, word)
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .semantics(mergeDescendants = true) { contentDescription = spoken },
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = number.toString(),
            style = Tokens.Typography.technicalCaption.style,
            color = Tokens.Text.secondary.color,
            textAlign = TextAlign.End,
            modifier = Modifier.width(WORD_NUMBER_WIDTH)
        )
        Text(
            text = word,
            style = Tokens.Typography.recoveryMaterial.style,
            color = Tokens.Text.primary.color
        )
    }
}

private fun copySensitivePhrase(context: Context, phrase: String) {
    val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return
    val clip = ClipData.newPlainText(context.getString(R.string.unlock_phrase_field_label), phrase)
    val sensitiveKey =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ClipDescription.EXTRA_IS_SENSITIVE
        } else {
            LEGACY_EXTRA_IS_SENSITIVE
        }
    clip.description.extras =
        PersistableBundle().apply {
            putBoolean(sensitiveKey, true)
        }
    clipboard.setPrimaryClip(clip)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun WordReview(words: List<String>, highlighted: Int?, modifier: Modifier = Modifier) {
    FlowRow(
        modifier = modifier.fillMaxWidth().testTag("unlock.phrase.wordReview"),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        words.forEachIndexed { index, word ->
            val isMarked = index == highlighted
            val spoken =
                if (isMarked) {
                    stringResource(R.string.unlock_phrase_word_unknown_a11y, index + 1, word)
                } else {
                    stringResource(R.string.unlock_setup_word_a11y, index + 1, word)
                }
            val itemModifier =
                if (isMarked) {
                    Modifier.border(
                        width = MARKED_WORD_BORDER_WIDTH,
                        color = Tokens.Line.focus.color,
                        shape = RoundedCornerShape(Tokens.Radius.control)
                    )
                } else {
                    Modifier
                }
            Row(
                modifier =
                    itemModifier
                        .padding(horizontal = Tokens.Space.small, vertical = Tokens.Space.tight)
                        .semantics(mergeDescendants = true) { contentDescription = spoken }
                        .testTag("unlock.phrase.word.${index + 1}"),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = (index + 1).toString(),
                    style = Tokens.Typography.technicalCaption.style,
                    color = Tokens.Text.tertiary.color
                )
                Text(
                    text = word,
                    style =
                        Tokens.Typography.recoveryMaterial.style.copy(
                            fontWeight = if (isMarked) FontWeight.SemiBold else FontWeight.Normal
                        ),
                    color = Tokens.Text.primary.color
                )
                if (isMarked) {
                    Icon(
                        imageVector = MemryIcons.warning,
                        contentDescription = null,
                        tint = Tokens.Interaction.destructive.color,
                        modifier = Modifier.size(MARKED_WORD_ICON_SIZE)
                    )
                }
            }
        }
    }
}
