package com.memrynote.app.features.notes.render

import android.graphics.Color
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.LocalMemryDark
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.notes.blocks.CodeRow
import com.memrynote.app.features.notes.blocks.plainText
import com.memrynote.app.features.notes.blocks.propValue
import com.memrynote.app.features.notes.page.NotePageSlots

private const val MATH_SIZE = 17f
private const val MAX_ZOOM = 4f
private const val DIAGRAM_ERROR_LINES = 4

internal fun registerRenderedBlocks(slots: NotePageSlots, renderer: BlockWebRenderer) {
    slots.codeStyler = CodeHighlighter::annotated
    slots.renderers.register("mathBlock") { row, _ ->
        MathBlock(row.block.propValue("latex").orEmpty(), renderer)
    }
    slots.renderers.register("diagram") { row, _ ->
        DiagramBlock(row.block.plainText, renderer)
    }
}

@Composable
internal fun MathBlock(latex: String, renderer: BlockWebRenderer, onEdit: (() -> Unit)? = null) {
    val modifier = Modifier.blockFace(
        latex,
        stringResource(R.string.notes_equation),
        stringResource(R.string.notes_edit_latex),
        onEdit
    )
    MathFormula(latex, renderer, modifier)
}

@Composable
internal fun DiagramBlock(source: String, renderer: BlockWebRenderer, onEdit: (() -> Unit)? = null) {
    val modifier = Modifier.blockFace(
        source,
        stringResource(R.string.notes_diagram),
        stringResource(R.string.notes_edit_mermaid),
        onEdit
    )
    DiagramPicture(source, renderer, modifier)
}

@Composable
private fun Modifier.blockFace(source: String, label: String, hint: String, onEdit: (() -> Unit)?): Modifier {
    val value = source.ifEmpty { stringResource(R.string.notes_source_empty) }
    val face = fillMaxWidth().semantics(mergeDescendants = true) {
        contentDescription = label
        stateDescription = value
    }
    return if (onEdit == null) {
        face
    } else {
        face.heightIn(min = Tokens.Size.minimumHitArea)
            .clickable(onClickLabel = hint, role = Role.Button, onClick = onEdit)
    }
}

@Composable
internal fun MathFormula(latex: String, renderer: BlockWebRenderer, modifier: Modifier = Modifier) {
    val color = Tokens.Text.primary.color.toArgb()
    val ink = "rgb(${Color.red(color)},${Color.green(color)},${Color.blue(color)})"
    val request = RenderRequest.Math(latex, ink, MATH_SIZE * LocalDensity.current.fontScale)
    BlockPicture(request, renderer, modifier) { image ->
        Box(Modifier.horizontalScroll(rememberScrollState())) {
            Image(
                image.bitmap,
                contentDescription = null,
                contentScale = ContentScale.FillBounds,
                modifier = Modifier.size(image.widthDp.dp, image.heightDp.dp)
            )
        }
    }
}

@Composable
internal fun DiagramPicture(source: String, renderer: BlockWebRenderer, modifier: Modifier = Modifier) {
    var zoom by rememberSaveable(source) { mutableFloatStateOf(1f) }
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    BlockPicture(RenderRequest.Diagram(source, LocalMemryDark.current), renderer, modifier) { image ->
        Box(
            Modifier.fillMaxWidth().clipToBounds().pointerInput(source) {
                awaitPointerEventScope {
                    while (true) {
                        val event = awaitPointerEvent()
                        if (event.changes.count { it.pressed } >= 2) {
                            zoom = (zoom * event.calculateZoom()).coerceIn(1f, MAX_ZOOM)
                            event.changes.forEach { it.consume() }
                        }
                    }
                }
            }
        ) {
            Image(
                image.bitmap,
                contentDescription = null,
                modifier = Modifier.width(image.widthDp.dp)
                    .aspectRatio(image.widthDp / image.heightDp)
                    .graphicsLayer {
                        scaleX = zoom
                        scaleY = zoom
                        transformOrigin = TransformOrigin(if (rtl) 1f else 0f, 0f)
                    }
            )
        }
    }
}

@Composable
private fun BlockPicture(
    request: RenderRequest,
    renderer: BlockWebRenderer,
    modifier: Modifier,
    image: @Composable (RenderOutput.Image) -> Unit
) {
    val math = request is RenderRequest.Math
    Box(modifier.padding(vertical = Tokens.Space.small)) {
        if (request.source.isEmpty()) {
            Text(
                if (math) {
                    "∑  " + stringResource(R.string.notes_add_equation)
                } else {
                    stringResource(R.string.notes_add_diagram)
                },
                color = Tokens.Text.secondary.color,
                style = Tokens.Typography.supporting.style
            )
            return@Box
        }
        var output by remember(request, renderer) { mutableStateOf(renderer.cached(request)) }
        LaunchedEffect(request, renderer) {
            if (output == null) output = renderer.render(request)
        }
        when (val result = output) {
            is RenderOutput.Image -> image(result)

            is RenderOutput.Invalid -> InvalidSource(request.source, result.message, math)

            RenderOutput.Unavailable, null -> CodeRow(language = if (math) "LaTeX" else "mermaid") {
                Text(
                    request.source,
                    style = Tokens.Typography.recoveryMaterial.style,
                    color = Tokens.Text.primary.color
                )
            }
        }
    }
}

@Composable
private fun InvalidSource(source: String, message: String, math: Boolean) {
    Column(
        modifier = Modifier.fillMaxWidth()
            .background(Tokens.Canvas.surface.color, RoundedCornerShape(Tokens.Radius.card))
            .padding(Tokens.Space.inset),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Text(
            source,
            modifier = Modifier.horizontalScroll(rememberScrollState()),
            color = Tokens.Interaction.destructive.color,
            style = Tokens.Typography.recoveryMaterial.style
        )
        Text(
            message,
            color = Tokens.Text.secondary.color,
            style = Tokens.Typography.technicalCaption.style,
            maxLines = if (math) Int.MAX_VALUE else DIAGRAM_ERROR_LINES
        )
    }
}
