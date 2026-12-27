package com.memrynote.app.spike.editor.b

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.os.Build
import android.text.Editable
import android.text.InputType
import android.text.Layout
import android.text.Spannable
import android.text.TextWatcher
import android.text.style.BackgroundColorSpan
import android.text.style.ForegroundColorSpan
import android.text.style.ReplacementSpan
import android.text.style.StrikethroughSpan
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import android.text.style.UnderlineSpan
import android.util.TypedValue
import android.view.ActionMode
import android.view.Gravity
import android.view.KeyEvent
import android.view.Menu
import android.view.MenuItem
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputConnectionWrapper
import android.view.inputmethod.InputMethodManager
import android.view.inputmethod.TextAttribute
import android.widget.EditText
import androidx.annotation.RequiresApi
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import com.memrynote.app.spike.editor.BlockDecoration
import com.memrynote.app.spike.editor.BlockFieldStyle
import com.memrynote.app.spike.editor.BlockTapTarget
import com.memrynote.app.spike.editor.BlockTextModel
import com.memrynote.app.spike.editor.EditorKey
import com.memrynote.app.spike.editor.FieldMenuItem
import com.memrynote.app.spike.editor.ProposedChange
import com.memrynote.app.spike.editor.layoutSegmentsFor
import com.memrynote.core.InlineRun
import kotlin.math.roundToInt

private const val CHIP_TEXT_COLOR = 0xFF0B5E86.toInt()
private const val CHIP_FILL_COLOR = 0x220B5E86
private const val CODE_BG_COLOR = 0x1AEBECED
private const val DEFAULT_TEXT_SIZE_SP = 16f

internal data class AppliedEditTextStyle(
    val textSizeSp: Float,
    val inkArgb: Int,
    val fontFamily: FontFamily?,
    val bold: Boolean,
    val lineHeightSp: Float,
    val align: TextAlign,
    val source: Boolean
) {
    companion object {
        fun from(style: BlockFieldStyle): AppliedEditTextStyle = AppliedEditTextStyle(
            textSizeSp = style.text.fontSize.value.takeIf { it > 0f } ?: DEFAULT_TEXT_SIZE_SP,
            inkArgb = style.ink.toArgb(),
            fontFamily = style.text.fontFamily,
            bold = (style.text.fontWeight?.weight ?: FontWeight.Normal.weight) >= FontWeight.SemiBold.weight,
            lineHeightSp = style.text.lineHeight.value,
            align = style.align,
            source = style.source
        )
    }
}

internal data class EditTextStyleDiff(
    val next: AppliedEditTextStyle,
    val textSizeChanged: Boolean,
    val inkChanged: Boolean,
    val typefaceChanged: Boolean,
    val lineHeightChanged: Boolean,
    val alignChanged: Boolean,
    val sourceChanged: Boolean
) {
    val anyChanged: Boolean
        get() = textSizeChanged || inkChanged || typefaceChanged || lineHeightChanged || alignChanged || sourceChanged
}

internal class EditTextStyleTracker {
    var current: AppliedEditTextStyle? = null
        private set

    fun diffAndCommit(style: BlockFieldStyle): EditTextStyleDiff? {
        val next = AppliedEditTextStyle.from(style)
        val prev = current
        if (prev == next) return null
        current = next
        return EditTextStyleDiff(
            next = next,
            textSizeChanged = prev == null || prev.textSizeSp != next.textSizeSp,
            inkChanged = prev == null || prev.inkArgb != next.inkArgb,
            typefaceChanged = prev == null || prev.fontFamily != next.fontFamily || prev.bold != next.bold,
            lineHeightChanged = prev == null || prev.lineHeightSp != next.lineHeightSp,
            alignChanged = prev == null || prev.align != next.align,
            sourceChanged = prev == null || prev.source != next.source
        )
    }
}

internal class EditTextSpanTracker {
    private data class SpanRenderKey(
        val shown: String,
        val runs: List<InlineRun>,
        val style: BlockFieldStyle,
        val density: Float
    )

    private var lastKey: SpanRenderKey? = null
    var hasAppliedMemrySpans: Boolean = false

    fun shouldApply(
        shown: String,
        runs: List<InlineRun>,
        style: BlockFieldStyle,
        density: Float,
        force: Boolean = false
    ): Boolean {
        val key = SpanRenderKey(shown = shown, runs = runs, style = style, density = density)
        val apply = force || lastKey != key
        if (apply) lastKey = key
        return apply
    }

    fun invalidate(clearAppliedFlag: Boolean = true) {
        lastKey = null
        if (clearAppliedFlag) hasAppliedMemrySpans = false
    }
}

private interface MemrySpan

private class MemryStyleSpan(style: Int) :
    StyleSpan(style),
    MemrySpan

private class MemryUnderlineSpan :
    UnderlineSpan(),
    MemrySpan

private class MemryStrikethroughSpan :
    StrikethroughSpan(),
    MemrySpan

private class MemryTypefaceSpan(family: String) :
    TypefaceSpan(family),
    MemrySpan

private class MemryForegroundSpan(color: Int) :
    ForegroundColorSpan(color),
    MemrySpan

private class MemryBackgroundSpan(color: Int) :
    BackgroundColorSpan(color),
    MemrySpan

internal class ChipReplacementSpan(
    val label: String,
    val target: BlockTapTarget?,
    private val textColor: Int,
    private val fillColor: Int,
    private val density: Float
) : ReplacementSpan(),
    MemrySpan {
    private val horizontalPad = 6f * density
    private val cornerRadius = 6f * density

    override fun getSize(paint: Paint, text: CharSequence, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int {
        if (fm != null) paint.getFontMetricsInt(fm)
        return (paint.measureText(label) + horizontalPad * 2f).roundToInt()
    }

    override fun draw(
        canvas: Canvas,
        text: CharSequence,
        start: Int,
        end: Int,
        x: Float,
        top: Int,
        y: Int,
        bottom: Int,
        paint: Paint
    ) {
        val width = paint.measureText(label) + horizontalPad * 2f
        val rect = RectF(x, top.toFloat() + 1f, x + width, bottom.toFloat() - 1f)
        val savedColor = paint.color
        val savedStyle = paint.style
        paint.color = fillColor
        paint.style = Paint.Style.FILL
        canvas.drawRoundRect(rect, cornerRadius, cornerRadius, paint)
        paint.color = textColor
        canvas.drawText(label, x + horizontalPad, y.toFloat(), paint)
        paint.color = savedColor
        paint.style = savedStyle
    }
}

internal interface BlockEditTextListener {
    fun onProposed(change: ProposedChange, preText: String, preSelection: TextRange): Boolean

    fun onAfterAcceptedChange(range: TextRange, inserted: String)

    fun onBackspaceAtStart()

    fun onKey(key: EditorKey): Boolean

    fun onTapped(target: BlockTapTarget)

    fun onSelectionChanged(selection: TextRange)

    fun onFocusChanged(focused: Boolean)

    fun onFormatItems(): List<FieldMenuItem>

    fun onReplayMutations(editable: Editable)
}

@SuppressLint("AppCompatCustomView")
@Suppress("TooManyFunctions") // Subclasses Android EditText with IME, span, key, and a11y hooks.
class BlockEditText(context: Context) : EditText(context) {
    internal var listener: BlockEditTextListener? = null
    internal var isHeadingBlock: Boolean = false
    internal var currentRuns: List<InlineRun> = emptyList()
    internal var currentDecorations: List<BlockDecoration> = emptyList()
    internal var suppressWatcher: Boolean = false

    private var sourceMode: Boolean? = null
    private val styleTracker = EditTextStyleTracker()
    private var spanTracker: EditTextSpanTracker? = null
    private var pendingComposing: Boolean? = null
    private var eatNextDelUp: Boolean = false
    private var watcherPreText: String = ""
    private var watcherPreSelection: TextRange = TextRange.Zero
    private var watcherChangeStart: Int = 0
    private var watcherBeforeCount: Int = 0
    private var watcherInserted: String = ""
    private var menuItems: List<FieldMenuItem> = emptyList()

    var undoSteps: Int = 0
        private set
    var redoSteps: Int = 0
        private set

    init {
        spanTracker = EditTextSpanTracker()
        background = null
        setPadding(0, 0, 0, 0)
        includeFontPadding = false
        isFocusable = true
        isFocusableInTouchMode = true
        applyInputType(source = false, restart = false)
        addTextChangedListener(buildTextWatcher())
        customSelectionActionModeCallback = buildSelectionActionModeCallback()
    }

    fun applyStyle(style: BlockFieldStyle) {
        val diff = styleTracker.diffAndCommit(style) ?: return
        val next = diff.next
        if (diff.textSizeChanged) {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, next.textSizeSp)
        }
        if (diff.inkChanged) {
            setTextColor(next.inkArgb)
        }
        if (diff.typefaceChanged) {
            val baseFamily = resolveTypefaceFamily(next.fontFamily)
            typeface = Typeface.create(baseFamily, if (next.bold) Typeface.BOLD else Typeface.NORMAL)
        }
        if (diff.lineHeightChanged && next.lineHeightSp > 0f) {
            val linePx = TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_SP,
                next.lineHeightSp,
                resources.displayMetrics
            ).roundToInt()
            if (linePx > 0) lineHeight = linePx
        }
        if (diff.alignChanged) {
            gravity = resolveGravity(next.align)
        }
        if (diff.sourceChanged) {
            applyInputType(source = next.source, restart = isFocused)
        }
    }

    override fun setText(text: CharSequence?, type: BufferType?) {
        spanTracker?.invalidate(clearAppliedFlag = true)
        super.setText(text, type)
    }

    @JvmOverloads
    fun applySpans(runs: List<InlineRun>, style: BlockFieldStyle, force: Boolean = false) {
        currentRuns = runs
        val editable = text ?: return
        val shown = editable.toString()
        val density = resources.displayMetrics.density
        val tracker = spanTracker ?: EditTextSpanTracker().also { spanTracker = it }
        if (!tracker.shouldApply(shown, runs, style, density, force = force)) return

        val segs = layoutSegmentsFor(runs)
        val decorations = collectDecorations(shown, segs, style)
        currentDecorations = decorations

        if (tracker.hasAppliedMemrySpans) {
            editable.getSpans(0, editable.length, MemrySpan::class.java).forEach { editable.removeSpan(it) }
        }
        val addedRunSpans = applyRunSpans(editable, segs, density)
        val addedDecSpans = applyDecorationSpans(editable, decorations)
        tracker.hasAppliedMemrySpans = addedRunSpans || addedDecSpans
    }

    internal fun invalidateSpanCache(clearAppliedFlag: Boolean = true) {
        spanTracker?.invalidate(clearAppliedFlag = clearAppliedFlag)
    }

    fun isComposingNow(): Boolean = pendingComposing ?: (text?.let { hasComposingSpan(it) } == true)

    fun currentComposingRange(): TextRange? {
        val editable = text ?: return null
        val start = BaseInputConnection.getComposingSpanStart(editable)
        val end = BaseInputConnection.getComposingSpanEnd(editable)
        return if (start >= 0 && end > start) TextRange(start, end) else null
    }

    fun currentSelectionRange(): TextRange {
        val len = text?.length ?: 0
        return TextRange(selectionStart.coerceIn(0, len), selectionEnd.coerceIn(0, len))
    }

    fun resetUndoTracking() {
        undoSteps = 0
        redoSteps = 0
    }

    fun performTypingUndo(): Boolean {
        val ok = undoSteps > 0 && onTextContextMenuItem(android.R.id.undo)
        if (ok) {
            undoSteps = (undoSteps - 1).coerceAtLeast(0)
            redoSteps += 1
        }
        return ok
    }

    fun performTypingRedo(): Boolean {
        val ok = redoSteps > 0 && onTextContextMenuItem(android.R.id.redo)
        if (ok) {
            redoSteps = (redoSteps - 1).coerceAtLeast(0)
            undoSteps += 1
        }
        return ok
    }

    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
        val base = super.onCreateInputConnection(outAttrs) ?: return null
        return BlockInputConnection(base)
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        val activeListener = listener
        val handled =
            if (activeListener != null && keyCode == KeyEvent.KEYCODE_DEL && isAtUncomposedStart()) {
                activeListener.onBackspaceAtStart()
                true
            } else {
                val mapped = mapKeyDownToEditorKey(keyCode, event)
                if (activeListener != null && mapped != null) activeListener.onKey(mapped) else false
            }
        return handled || super.onKeyDown(keyCode, event)
    }

    override fun onSelectionChanged(selStart: Int, selEnd: Int) {
        super.onSelectionChanged(selStart, selEnd)
        if (!suppressWatcher) listener?.onSelectionChanged(currentSelectionRange())
    }

    override fun onFocusChanged(focused: Boolean, direction: Int, previouslyFocusedRect: Rect?) {
        super.onFocusChanged(focused, direction, previouslyFocusedRect)
        listener?.onFocusChanged(focused)
    }

    override fun performClick(): Boolean = super.performClick()

    override fun onTouchEvent(event: MotionEvent): Boolean {
        val hit = if (event.action == MotionEvent.ACTION_UP) hitTestTapTarget(event.x, event.y) else null
        return if (hit != null) {
            performClick()
            listener?.onTapped(hit)
            true
        } else {
            super.onTouchEvent(event)
        }
    }

    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        info.isHeading = isHeadingBlock
        val raw = text?.toString().orEmpty()
        if (raw.contains(BlockTextModel.PLACEHOLDER_CHAR)) {
            info.text = buildAccessibleText(currentRuns)
        }
    }

    private fun isAtUncomposedStart(): Boolean = selectionStart == 0 && selectionEnd == 0 && !isComposingNow()

    private fun hitTestTapTarget(touchX: Float, touchY: Float): BlockTapTarget? {
        val textLayout = layout
        val editable = text
        return if (textLayout == null || editable == null) {
            null
        } else {
            resolveTapAtCoordinates(textLayout, editable, touchX, touchY)
        }
    }

    private fun resolveTapAtCoordinates(
        textLayout: Layout,
        editable: Editable,
        touchX: Float,
        touchY: Float
    ): BlockTapTarget? {
        val x = touchX - totalPaddingLeft + scrollX
        val y = touchY - totalPaddingTop + scrollY
        val line = textLayout.getLineForVertical(y.toInt().coerceIn(0, textLayout.height.coerceAtLeast(1) - 1))
        val inLine = y in textLayout.getLineTop(line).toFloat()..textLayout.getLineBottom(line).toFloat()
        if (!inLine) return null
        val chipHit = findHitChipSpan(textLayout, editable, line, x)
        val offset = textLayout.getOffsetForHorizontal(line, x)
        return chipHit ?: currentDecorations.firstOrNull { dec ->
            dec.tap != null && offset in dec.range.min until dec.range.max
        }?.tap
    }

    private fun findHitChipSpan(textLayout: Layout, editable: Editable, line: Int, x: Float): BlockTapTarget? =
        editable.getSpans(0, editable.length, ChipReplacementSpan::class.java).firstOrNull { chip ->
            val start = editable.getSpanStart(chip)
            val end = editable.getSpanEnd(chip)
            val onLine = start >= 0 && end > start && textLayout.getLineForOffset(start) == line
            if (!onLine) {
                false
            } else {
                val left = textLayout.getPrimaryHorizontal(start)
                val right = left + chip.getSize(paint, editable, start, end, null)
                x in left..right
            }
        }?.target

    private fun buildTextWatcher(): TextWatcher = object : TextWatcher {
        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {
            if (suppressWatcher) return
            watcherPreText = s?.toString().orEmpty()
            watcherPreSelection = currentSelectionRange()
            watcherChangeStart = start
            watcherBeforeCount = count
        }

        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
            if (suppressWatcher) return
            watcherInserted =
                if (s != null && start >= 0 && start + count <= s.length) {
                    s.subSequence(start, start + count).toString()
                } else {
                    ""
                }
        }

        override fun afterTextChanged(s: Editable?) {
            if (suppressWatcher || s == null) return
            val activeListener = listener ?: return
            val change =
                ProposedChange(
                    range = TextRange(watcherChangeStart, watcherChangeStart + watcherBeforeCount),
                    text = watcherInserted,
                    composing = pendingComposing ?: hasComposingSpan(s)
                )
            if (activeListener.onProposed(change, watcherPreText, watcherPreSelection)) {
                revertAndReplay(s, activeListener)
            } else {
                undoSteps += 1
                redoSteps = 0
                activeListener.onAfterAcceptedChange(change.range, change.text)
            }
        }
    }

    private fun revertAndReplay(editable: Editable, activeListener: BlockEditTextListener) {
        suppressWatcher = true
        beginBatchEdit()
        try {
            editable.replace(0, editable.length, watcherPreText)
            spanTracker?.invalidate(clearAppliedFlag = false)
            val clampedStart = watcherPreSelection.start.coerceIn(0, editable.length)
            val clampedEnd = watcherPreSelection.end.coerceIn(0, editable.length)
            setSelection(clampedStart, clampedEnd)
            activeListener.onReplayMutations(editable)
        } finally {
            endBatchEdit()
            suppressWatcher = false
        }
    }

    private fun buildSelectionActionModeCallback(): ActionMode.Callback = object : ActionMode.Callback {
        override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
            menuItems = listener?.onFormatItems().orEmpty()
            menuItems.forEachIndexed { idx, item ->
                menu.add(Menu.NONE, FORMAT_MENU_ID_BASE + idx, Menu.NONE, item.label)
                    .setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
            }
            return true
        }

        override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean = false

        override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
            val entry = menuItems.getOrNull(item.itemId - FORMAT_MENU_ID_BASE) ?: return false
            entry.run()
            mode.finish()
            return true
        }

        override fun onDestroyActionMode(mode: ActionMode) {
            menuItems = emptyList()
        }
    }

    private fun applyInputType(source: Boolean, restart: Boolean) {
        if (sourceMode == source) return
        sourceMode = source
        inputType =
            if (source) {
                InputType.TYPE_CLASS_TEXT or
                    InputType.TYPE_TEXT_FLAG_MULTI_LINE or
                    InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS or
                    InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
            } else {
                InputType.TYPE_CLASS_TEXT or
                    InputType.TYPE_TEXT_FLAG_MULTI_LINE or
                    InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or
                    InputType.TYPE_TEXT_FLAG_AUTO_CORRECT
            }
        if (restart) {
            val imm = context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
            imm?.restartInput(this)
        }
    }

    private fun hasComposingSpan(editable: Editable): Boolean {
        val start = BaseInputConnection.getComposingSpanStart(editable)
        val end = BaseInputConnection.getComposingSpanEnd(editable)
        return start >= 0 && end > start
    }

    private inner class BlockInputConnection(target: InputConnection) : InputConnectionWrapper(target, true) {
        private var batchDepth = 0

        override fun beginBatchEdit(): Boolean {
            batchDepth += 1
            return super.beginBatchEdit()
        }

        override fun endBatchEdit(): Boolean {
            val result = super.endBatchEdit()
            batchDepth = (batchDepth - 1).coerceAtLeast(0)
            if (batchDepth == 0) pendingComposing = null
            return result
        }

        override fun deleteSurroundingText(beforeLength: Int, afterLength: Int): Boolean {
            val deletingBackward = beforeLength > 0 && afterLength == 0
            return if (deletingBackward && isAtUncomposedStart()) {
                listener?.onBackspaceAtStart()
                true
            } else {
                super.deleteSurroundingText(beforeLength, afterLength)
            }
        }

        override fun sendKeyEvent(event: KeyEvent): Boolean {
            val intercepted = interceptDelKeyEvent(event)
            return intercepted || super.sendKeyEvent(event)
        }

        private fun interceptDelKeyEvent(event: KeyEvent): Boolean {
            if (event.keyCode != KeyEvent.KEYCODE_DEL) return false
            return when {
                event.action == KeyEvent.ACTION_DOWN && isAtUncomposedStart() -> {
                    eatNextDelUp = true
                    listener?.onBackspaceAtStart()
                    true
                }

                event.action == KeyEvent.ACTION_UP && eatNextDelUp -> {
                    eatNextDelUp = false
                    true
                }

                else -> false
            }
        }

        override fun setComposingText(text: CharSequence?, newCursorPosition: Int): Boolean {
            pendingComposing = !text.isNullOrEmpty()
            return try {
                super.setComposingText(text, newCursorPosition)
            } finally {
                if (batchDepth == 0) pendingComposing = null
            }
        }

        @RequiresApi(Build.VERSION_CODES.TIRAMISU)
        override fun setComposingText(
            text: CharSequence,
            newCursorPosition: Int,
            textAttribute: TextAttribute?
        ): Boolean {
            pendingComposing = text.isNotEmpty()
            return try {
                super.setComposingText(text, newCursorPosition, textAttribute)
            } finally {
                if (batchDepth == 0) pendingComposing = null
            }
        }

        override fun setComposingRegion(start: Int, end: Int): Boolean {
            pendingComposing = start != end
            return try {
                super.setComposingRegion(start, end)
            } finally {
                if (batchDepth == 0) pendingComposing = null
            }
        }

        override fun commitText(text: CharSequence?, newCursorPosition: Int): Boolean {
            pendingComposing = false
            return try {
                super.commitText(text, newCursorPosition)
            } finally {
                if (batchDepth == 0) pendingComposing = null
            }
        }

        @RequiresApi(Build.VERSION_CODES.TIRAMISU)
        override fun commitText(text: CharSequence, newCursorPosition: Int, textAttribute: TextAttribute?): Boolean {
            pendingComposing = false
            return try {
                super.commitText(text, newCursorPosition, textAttribute)
            } finally {
                if (batchDepth == 0) pendingComposing = null
            }
        }

        override fun finishComposingText(): Boolean {
            pendingComposing = false
            return try {
                super.finishComposingText()
            } finally {
                if (batchDepth == 0) pendingComposing = null
            }
        }
    }

    private companion object {
        const val FORMAT_MENU_ID_BASE = 0x5100
    }
}

private fun resolveTypefaceFamily(family: FontFamily?): Typeface = when {
    family == FontFamily.Monospace -> Typeface.MONOSPACE
    family == FontFamily.Serif -> Typeface.SERIF
    else -> Typeface.SANS_SERIF
}

private fun resolveGravity(align: TextAlign): Int = when (align) {
    TextAlign.Center -> Gravity.CENTER_HORIZONTAL or Gravity.TOP
    TextAlign.End, TextAlign.Right -> Gravity.END or Gravity.TOP
    else -> Gravity.START or Gravity.TOP
}

private fun mapKeyDownToEditorKey(keyCode: Int, event: KeyEvent): EditorKey? =
    if (event.isCtrlPressed || event.isMetaPressed) {
        mapCtrlKeyDown(keyCode, event.isShiftPressed)
    } else {
        mapPlainKeyDown(keyCode, event.isShiftPressed)
    }

private fun mapCtrlKeyDown(keyCode: Int, shift: Boolean): EditorKey? = when (keyCode) {
    KeyEvent.KEYCODE_Z -> if (shift) EditorKey.Redo else EditorKey.Undo
    KeyEvent.KEYCODE_B -> EditorKey.Bold
    KeyEvent.KEYCODE_I -> EditorKey.Italic
    KeyEvent.KEYCODE_U -> EditorKey.Underline
    else -> null
}

private fun mapPlainKeyDown(keyCode: Int, shift: Boolean): EditorKey? = when (keyCode) {
    KeyEvent.KEYCODE_ENTER -> if (shift) null else EditorKey.Enter
    KeyEvent.KEYCODE_TAB -> if (shift) EditorKey.ShiftTab else EditorKey.Tab
    KeyEvent.KEYCODE_ESCAPE -> EditorKey.Escape
    else -> null
}

private fun collectDecorations(
    shown: String,
    segs: List<BlockTextModel.Segment>,
    style: BlockFieldStyle
): List<BlockDecoration> {
    val decorators = style.decorators
    val marksLookup: (Int) -> Set<String> = { idx -> BlockTextModel.marksAt(segs, idx) }
    return when (decorators.size) {
        0 -> emptyList()

        1 -> decorators[0].decorate(shown, marksLookup, style)

        else -> {
            val out = ArrayList<BlockDecoration>()
            for (i in decorators.indices) {
                out.addAll(decorators[i].decorate(shown, marksLookup, style))
            }
            out
        }
    }
}

private fun applyRunSpans(editable: Editable, segs: List<BlockTextModel.Segment>, density: Float): Boolean {
    var applied = false
    for (i in segs.indices) {
        val seg = segs[i]
        val start = seg.shownStart.coerceIn(0, editable.length)
        val end = seg.shownEnd.coerceIn(start, editable.length)
        if (end <= start) continue
        if (seg.isNode) {
            editable.setSpan(
                ChipReplacementSpan(
                    label = BlockTextModel.chipLabel(seg.run),
                    target = BlockTextModel.chipTapTarget(seg.run),
                    textColor = CHIP_TEXT_COLOR,
                    fillColor = CHIP_FILL_COLOR,
                    density = density
                ),
                start,
                end,
                Spannable.SPAN_EXCLUSIVE_EXCLUSIVE
            )
            applied = true
        } else if (seg.run.marks.isNotEmpty()) {
            if (applyMarkSpans(editable, seg.run.marks, start, end)) applied = true
        }
    }
    return applied
}

private fun applyMarkSpans(editable: Editable, marks: List<String>, start: Int, end: Int): Boolean {
    var applied = false
    for (i in marks.indices) {
        val mark = marks[i]
        val span: Any? =
            when (mark) {
                "bold" -> MemryStyleSpan(Typeface.BOLD)
                "italic" -> MemryStyleSpan(Typeface.ITALIC)
                "underline" -> MemryUnderlineSpan()
                "strike" -> MemryStrikethroughSpan()
                "code" -> MemryTypefaceSpan("monospace")
                else -> null
            }
        if (span != null) {
            editable.setSpan(span, start, end, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE)
            applied = true
        }
        if (mark == "code") {
            editable.setSpan(MemryBackgroundSpan(CODE_BG_COLOR), start, end, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE)
            applied = true
        }
    }
    return applied
}

private fun applyDecorationSpans(editable: Editable, decorations: List<BlockDecoration>): Boolean {
    var applied = false
    for (i in decorations.indices) {
        val dec = decorations[i]
        val start = dec.range.min.coerceIn(0, editable.length)
        val end = dec.range.max.coerceIn(start, editable.length)
        if (end <= start) continue
        dec.color?.let {
            editable.setSpan(MemryForegroundSpan(it.toArgb()), start, end, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE)
            applied = true
        }
        dec.background?.let {
            editable.setSpan(MemryBackgroundSpan(it.toArgb()), start, end, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE)
            applied = true
        }
    }
    return applied
}

private fun buildAccessibleText(runs: List<InlineRun>): String = buildString {
    for (seg in layoutSegmentsFor(runs)) {
        append(if (seg.isNode) BlockTextModel.chipLabel(seg.run) else seg.text)
    }
}
