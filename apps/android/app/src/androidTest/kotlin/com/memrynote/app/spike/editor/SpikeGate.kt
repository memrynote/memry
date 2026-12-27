package com.memrynote.app.spike.editor

import android.content.Intent
import android.os.Build
import android.provider.Settings
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import androidx.test.core.app.ApplicationProvider
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.app.spike.editor.b.BlockEditText
import java.io.File
import org.junit.Assume

object SpikeGate {
    private const val GBOARD_PREFIX = "com.google.android.inputmethod.latin/"

    fun requireEnabled() {
        val args = InstrumentationRegistry.getArguments()
        Assume.assumeTrue(
            "Spike tests are gated by -Pandroid.testInstrumentationRunnerArguments.memrySpike=1",
            args.getString("memrySpike") == "1"
        )
    }

    fun requireGboardDefault(): String {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val ime = Settings.Secure.getString(context.contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD).orEmpty()
        check(ime.startsWith(GBOARD_PREFIX)) {
            "Expected Gboard as default IME ($GBOARD_PREFIX*), got '$ime'"
        }
        return ime
    }

    fun evidenceDir(subpath: String): File {
        val base = InstrumentationRegistry.getInstrumentation().targetContext.getExternalFilesDir("spike-evidence")
        val dir = File(base, subpath)
        dir.mkdirs()
        return dir
    }

    fun writeEvidence(relativePath: String, content: String): File {
        val file = File(evidenceDir(""), relativePath)
        file.parentFile?.mkdirs()
        file.writeText(content)
        return file
    }

    fun recordMeasurement(id: String, candidate: SpikeCandidate, pass: Boolean, detail: String) {
        val api = Build.VERSION.SDK_INT
        val escaped = detail.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n")
        val json =
            """{"id":"$id","candidate":"${candidate.name}","wire":"${candidate.wireName}",""" +
                """"api":$api,"pass":$pass,"detail":"$escaped"}"""
        writeEvidence("results/$api/${candidate.name}-$id.json", json)
    }

    fun spikeIntent(
        candidate: SpikeCandidate,
        blocks: Int = 0,
        scenario: String? = "showcase",
        caseLabel: String = "test",
        restyleOnEdit: Boolean = false
    ): Intent = Intent(ApplicationProvider.getApplicationContext(), EditorSpikeActivity::class.java).apply {
        putExtra(EditorSpikeActivity.EXTRA_CANDIDATE, candidate.name)
        putExtra(EditorSpikeActivity.EXTRA_BLOCKS, blocks)
        if (scenario != null) putExtra(EditorSpikeActivity.EXTRA_SCENARIO, scenario)
        putExtra(EditorSpikeActivity.EXTRA_CASE, caseLabel)
        putExtra(EditorSpikeActivity.EXTRA_RESTYLE_ON_EDIT, restyleOnEdit)
    }

    fun forceRestyle(activity: EditorSpikeActivity, candidate: SpikeCandidate, blockId: String) {
        val handle = activity.registry.activeHandle(blockId) ?: return
        when (candidate) {
            SpikeCandidate.A1, SpikeCandidate.A2 -> {
                (handle as? com.memrynote.app.spike.editor.a.ComposeBlockFieldHandle)?.bumpStyleVersion()
            }

            SpikeCandidate.B -> {
                val viewHandle = handle as? com.memrynote.app.spike.editor.b.ViewBlockFieldHandle
                val editText = viewHandle?.editText
                val style = viewHandle?.currentStyle
                if (editText != null && style != null) {
                    editText.applySpans(activity.registry.state(blockId).runs, style, force = true)
                }
            }
        }
    }

    fun obtainInputConnection(activity: EditorSpikeActivity, candidate: SpikeCandidate): InputConnection {
        val hostView =
            when (candidate) {
                SpikeCandidate.A1, SpikeCandidate.A2 -> findComposeHostView(activity.window.decorView)
                SpikeCandidate.B -> findFocusedBlockEditText(activity.window.decorView)
            }
        return requireNotNull(hostView?.onCreateInputConnection(EditorInfo())) {
            "Failed to obtain InputConnection for $candidate (hostView=$hostView)"
        }
    }

    private fun findComposeHostView(root: View): View? = when {
        root.javaClass.name.contains("AndroidComposeView") -> root
        root is ViewGroup -> (0 until root.childCount).firstNotNullOfOrNull { findComposeHostView(root.getChildAt(it)) }
        else -> null
    }

    private fun findFocusedBlockEditText(root: View): BlockEditText? = when {
        root is BlockEditText && root.isFocused -> root

        root is ViewGroup ->
            (0 until root.childCount).firstNotNullOfOrNull { findFocusedBlockEditText(root.getChildAt(it)) }

        else -> null
    }
}
