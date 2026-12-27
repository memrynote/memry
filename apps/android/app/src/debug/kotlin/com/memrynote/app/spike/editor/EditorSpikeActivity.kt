package com.memrynote.app.spike.editor

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.Choreographer
import android.view.View
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.InterceptPlatformTextInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import com.memrynote.app.core.Log
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.design.Tokens
import com.memrynote.app.spike.editor.a.ComposeInputRules
import com.memrynote.core.Block
import java.io.File

data class ImeBottomSample(val frameTimeNanos: Long, val imeBottomPx: Int, val imeVisible: Boolean)

class ImeInsetTracker {
    private val lock = Any()
    private val samples = ArrayList<ImeBottomSample>()
    private var attachedView: View? = null
    private var running: Boolean = false

    private val frameCallback =
        object : Choreographer.FrameCallback {
            override fun doFrame(frameTimeNanos: Long) {
                if (!running) return
                sampleNow(frameTimeNanos)
                Choreographer.getInstance().postFrameCallback(this)
            }
        }

    fun attach(view: View) {
        attachedView = view
        ViewCompat.setWindowInsetsAnimationCallback(
            view,
            object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
                override fun onProgress(
                    insets: WindowInsetsCompat,
                    runningAnimations: MutableList<WindowInsetsAnimationCompat>
                ): WindowInsetsCompat {
                    val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
                    synchronized(lock) {
                        samples.add(
                            ImeBottomSample(
                                frameTimeNanos = System.nanoTime(),
                                imeBottomPx = ime.bottom,
                                imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime())
                            )
                        )
                    }
                    return insets
                }
            }
        )
    }

    fun startSampling() {
        synchronized(lock) { samples.clear() }
        running = true
        Choreographer.getInstance().postFrameCallback(frameCallback)
    }

    fun stopSampling(): List<ImeBottomSample> {
        running = false
        Choreographer.getInstance().removeFrameCallback(frameCallback)
        return synchronized(lock) { samples.toList() }
    }

    fun snapshot(): List<ImeBottomSample> = synchronized(lock) { samples.toList() }

    private fun sampleNow(frameTimeNanos: Long) {
        val view = attachedView ?: return
        val insets = ViewCompat.getRootWindowInsets(view) ?: return
        val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
        synchronized(lock) {
            samples.add(
                ImeBottomSample(
                    frameTimeNanos = frameTimeNanos,
                    imeBottomPx = ime.bottom,
                    imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime())
                )
            )
        }
    }
}

class EditorSpikeActivity : ComponentActivity() {
    var candidate by mutableStateOf(SpikeCandidate.A2)
        private set
    var caseLabel by mutableStateOf("default")
        private set
    var document by mutableStateOf(SpikeDocument(SpikeDocumentGenerator.showcase()))
        private set
    var registry by mutableStateOf(BlockFieldRegistry(SpikeCandidate.A2))
        private set
    var session by mutableStateOf(SpikeSession(document, registry))
        private set
    var listState: LazyListState? = null
        private set
    var firstFrameNanos: Long = 0L
        private set
    var createStartNanos: Long = 0L
        private set

    val imeInsetTracker: ImeInsetTracker = ImeInsetTracker()

    override fun onCreate(savedInstanceState: Bundle?) {
        createStartNanos = System.nanoTime()
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        configureFromIntent(intent)
        imeInsetTracker.attach(window.decorView)
        window.decorView.post {
            if (firstFrameNanos == 0L) {
                firstFrameNanos = System.nanoTime()
            }
        }
        setContent {
            MemryTheme {
                val lazyState = rememberLazyListState()
                listState = lazyState
                EditorSpikeScreen(
                    uiState = SpikeUiState(candidate, caseLabel, document, registry, session),
                    listState = lazyState
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val dumpTarget = intent.getStringExtra(EXTRA_DUMP_LOG)
        if (!dumpTarget.isNullOrBlank()) {
            writeLogsToExternal(dumpTarget)
            return
        }
        configureFromIntent(intent)
    }

    fun writeLogsToExternal(name: String): File {
        val dir = File(getExternalFilesDir("spike-evidence"), "logs").apply { mkdirs() }
        val file = File(dir, name)
        val content =
            buildString {
                appendLine("# candidate=${candidate.bannerLabel} api=${Build.VERSION.SDK_INT} case=$caseLabel")
                appendLine("## emitted")
                append(registry.eventLog.formatEmittedLog())
                appendLine("## proposed")
                append(registry.eventLog.formatProposedLog())
            }
        file.writeText(content)
        Log.app.info("spike.log.written")
        return file
    }

    private fun configureFromIntent(intent: Intent) {
        val resolvedCandidate =
            SpikeCandidate.fromExtra(
                raw = intent.getStringExtra(EXTRA_CANDIDATE),
                variant = intent.getStringExtra(EXTRA_VARIANT)
            )
        val blocksCount = intent.getIntExtra(EXTRA_BLOCKS, DEFAULT_BLOCKS)
        val scenario = intent.getStringExtra(EXTRA_SCENARIO)
        val restyleOnEdit = intent.getBooleanExtra(EXTRA_RESTYLE_ON_EDIT, false)
        val label = intent.getStringExtra(EXTRA_CASE) ?: "${resolvedCandidate.bannerLabel}-$blocksCount"

        val blocks =
            when (scenario) {
                "showcase" -> SpikeDocumentGenerator.showcase()

                else ->
                    if (blocksCount <= 0) {
                        SpikeDocumentGenerator.showcase()
                    } else {
                        SpikeDocumentGenerator.generate(count = blocksCount)
                    }
            }

        val doc = SpikeDocument(blocks)
        val reg = BlockFieldRegistry(candidate = resolvedCandidate)
        val sess = SpikeSession(doc, reg).apply { enableRestyleDecorator = restyleOnEdit }

        candidate = resolvedCandidate
        caseLabel = label
        document = doc
        registry = reg
        session = sess
    }

    companion object {
        const val EXTRA_CANDIDATE = "candidate"
        const val EXTRA_VARIANT = "variant"
        const val EXTRA_BLOCKS = "blocks"
        const val EXTRA_SCENARIO = "scenario"
        const val EXTRA_CASE = "case"
        const val EXTRA_RESTYLE_ON_EDIT = "restyle_on_edit"
        const val EXTRA_DUMP_LOG = "dump_log"
        private const val DEFAULT_BLOCKS = 2000
    }
}

@Immutable
data class SpikeUiState(
    val candidate: SpikeCandidate,
    val caseLabel: String,
    val document: SpikeDocument,
    val registry: BlockFieldRegistry,
    val session: SpikeSession
)

@Composable
fun EditorSpikeScreen(uiState: SpikeUiState, listState: LazyListState) {
    val blockSlots by uiState.document.blockSlots.collectAsState()
    val background = Tokens.Canvas.background.color
    val border = Tokens.Line.border.color

    Column(
        modifier =
            Modifier
                .fillMaxSize()
                .background(background)
                .safeDrawingPadding()
                .imePadding()
                .semantics { testTagsAsResourceId = true }
    ) {
        SpikeBanner(
            candidateLabel = uiState.candidate.bannerLabel,
            caseLabel = uiState.caseLabel,
            blockCount = blockSlots.size
        )
        HorizontalDivider(color = border)

        val interceptor = remember(uiState.registry) { ComposeInputRules.buildComposingInterceptor(uiState.registry) }
        InterceptPlatformTextInput(interceptor = interceptor) {
            LazyColumn(
                state = listState,
                modifier =
                    Modifier
                        .fillMaxSize()
                        .testTag("spike.list")
                        .padding(horizontal = Tokens.Space.inset)
            ) {
                items(
                    items = blockSlots,
                    key = { slot -> slot.key },
                    contentType = { slot -> slot.kind }
                ) { slot ->
                    SpikeBlockRowSlot(
                        slot = slot,
                        document = uiState.document,
                        registry = uiState.registry,
                        session = uiState.session
                    )
                }
            }
        }
    }
}

@Composable
private fun SpikeBanner(candidateLabel: String, caseLabel: String, blockCount: Int) {
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .background(Tokens.Canvas.surface.color)
                .padding(horizontal = Tokens.Space.inset, vertical = Tokens.Space.small)
                .testTag("spike.banner"),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = "S09 $candidateLabel | API ${Build.VERSION.SDK_INT} | $caseLabel",
            style = Tokens.Typography.technicalCaption.style,
            color = Tokens.Text.primary.color
        )
        Text(
            text = "$blockCount blk",
            style = Tokens.Typography.technicalCaption.style,
            color = Tokens.Text.secondary.color
        )
    }
}

@Composable
private fun SpikeBlockRowSlot(
    slot: BlockSlot,
    document: SpikeDocument,
    registry: BlockFieldRegistry,
    session: SpikeSession
) {
    val block by remember(slot.key, document) { document.blockFlow(slot.key) }.collectAsState()
    val current = block ?: return
    SpikeBlockRow(block = current, registry = registry, session = session)
}

@Composable
private fun SpikeBlockRow(block: Block, registry: BlockFieldRegistry, session: SpikeSession) {
    if (block.kind == "divider") {
        Box(modifier = Modifier.fillMaxWidth().padding(vertical = Tokens.Space.medium).testTag("row.${block.id}")) {
            HorizontalDivider(color = Tokens.Line.border.color)
        }
        return
    }
    val fieldStyle = styleForBlock(block = block, ink = Tokens.Text.primary.color, session = session)
    val rowModifier = Modifier.fillMaxWidth().padding(vertical = Tokens.Space.tight).testTag("row.${block.id}")
    val prefix = rowPrefixFor(block)
    when {
        prefix != null ->
            Row(modifier = rowModifier, verticalAlignment = Alignment.Top) {
                Text(
                    text = prefix,
                    style = Tokens.Typography.body.style,
                    color = Tokens.Text.secondary.color,
                    modifier = Modifier.padding(end = Tokens.Space.small)
                )
                EditableBlockField(block, fieldStyle, session, registry, modifier = Modifier.weight(1f))
            }

        block.kind == "quote" -> QuoteBlockRow(block, fieldStyle, session, registry, rowModifier)

        block.kind == "codeBlock" -> CodeBlockRow(block, fieldStyle, session, registry, rowModifier)

        else -> Box(modifier = rowModifier) { EditableBlockField(block, fieldStyle, session, registry) }
    }
}

private fun rowPrefixFor(block: Block): String? = when (block.kind) {
    "bulletListItem" -> "\u2022"
    "numberedListItem" -> "${block.props.firstOrNull { it.name == "start" }?.value ?: "1"}."
    "checkListItem" -> if (block.props.firstOrNull { it.name == "checked" }?.value == "true") "[x]" else "[ ]"
    else -> null
}

@Composable
private fun QuoteBlockRow(
    block: Block,
    style: BlockFieldStyle,
    session: SpikeSession,
    registry: BlockFieldRegistry,
    modifier: Modifier
) {
    Row(modifier = modifier, verticalAlignment = Alignment.Top) {
        Box(modifier = Modifier.width(3.dp).height(24.dp).background(Tokens.Line.border.color))
        Spacer(modifier = Modifier.width(Tokens.Space.small))
        EditableBlockField(block, style, session, registry, modifier = Modifier.weight(1f))
    }
}

@Composable
private fun CodeBlockRow(
    block: Block,
    style: BlockFieldStyle,
    session: SpikeSession,
    registry: BlockFieldRegistry,
    modifier: Modifier
) {
    Box(modifier = modifier.background(Tokens.Canvas.surface.color).padding(Tokens.Space.small)) {
        EditableBlockField(block, style, session, registry)
    }
}

private fun styleForBlock(
    block: Block,
    ink: androidx.compose.ui.graphics.Color,
    session: SpikeSession
): BlockFieldStyle {
    val textStyle =
        when (block.kind) {
            "heading" -> {
                val level = block.props.firstOrNull { it.name == "level" }?.value?.toIntOrNull() ?: 1
                Tokens.Typography.bodyHeading(level).style
            }

            "codeBlock" -> Tokens.Typography.recoveryMaterial.style

            else -> Tokens.Typography.body.style
        }
    return BlockFieldStyle(
        text = textStyle,
        ink = ink,
        align = TextAlign.Start,
        source = block.kind == "codeBlock",
        decorators = session.decoratorsFor(block)
    )
}
