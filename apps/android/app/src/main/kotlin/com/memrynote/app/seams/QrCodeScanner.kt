package com.memrynote.app.seams

import android.content.Context
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import android.util.Size
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.CameraState
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.core.SurfaceRequest
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.lifecycle.awaitInstance
import androidx.camera.mlkit.vision.MlKitAnalyzer
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.Observer
import androidx.lifecycle.ProcessLifecycleOwner
import com.google.mlkit.vision.barcode.BarcodeScanner
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.memrynote.app.app.PermissionHost
import com.memrynote.app.core.Log
import com.memrynote.core.CaptureException
import com.memrynote.core.CapturePermission
import com.memrynote.core.CodeCapture
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

enum class CameraInterruption {
    SHARED_SCREEN,
    IN_USE
}

interface QrScanner : CodeCapture {
    val surfaceRequest: StateFlow<SurfaceRequest?>
    val interruption: StateFlow<CameraInterruption?>
}

@Suppress("TooManyFunctions")
class QrCodeScanner(
    private val context: Context,
    private val permission: CameraPermissionChecking,
    private val host: PermissionHost,
    private val providers: suspend () -> ProcessCameraProvider = {
        ProcessCameraProvider.awaitInstance(context)
    },
    private val log: Log = Log.capture
) : QrScanner {
    private class ActiveScan(val continuation: CancellableContinuation<String>, val provider: ProcessCameraProvider) {
        var preview: Preview? = null
        var analysis: ImageAnalysis? = null
        var camera: Camera? = null
        var cameraStateObserver: Observer<CameraState>? = null
        var lifecycle: ScanLifecycle? = null
        var barcodeScanner: BarcodeScanner? = null
        var analysisExecutor: ExecutorService? = null
    }

    private val _surfaceRequest = MutableStateFlow<SurfaceRequest?>(null)
    override val surfaceRequest: StateFlow<SurfaceRequest?> = _surfaceRequest.asStateFlow()

    private val _interruption = MutableStateFlow<CameraInterruption?>(null)
    override val interruption: StateFlow<CameraInterruption?> = _interruption.asStateFlow()

    private val inFlight = AtomicReference<ActiveScan?>(null)

    override suspend fun permission(): CapturePermission = permission.status()

    override suspend fun requestPermission(): CapturePermission = permission.request()

    override suspend fun scan(): String {
        ensureCameraPermittedAndPresent()
        val provider = awaitCameraProvider()
        val selector = resolveCameraSelector(provider)
            ?: throw CaptureException.Failed("this device has no camera")

        return withContext(Dispatchers.Main.immediate) {
            suspendCancellableCoroutine { continuation ->
                val active = ActiveScan(continuation = continuation, provider = provider)
                if (!inFlight.compareAndSet(null, active)) {
                    continuation.resumeWith(Result.failure(CaptureException.Failed("a scan is already running")))
                    return@suspendCancellableCoroutine
                }

                continuation.invokeOnCancellation {
                    finish(active, Result.failure(CaptureException.Cancelled()))
                }

                startCamera(active, provider, selector)
            }
        }
    }

    private fun ensureCameraPermittedAndPresent() {
        val failure =
            when (permission.status()) {
                CapturePermission.GRANTED ->
                    if (!context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) {
                        CaptureException.Failed("this device has no camera")
                    } else {
                        null
                    }

                CapturePermission.RESTRICTED -> CaptureException.Restricted()

                CapturePermission.DENIED,
                CapturePermission.NOT_ASKED -> CaptureException.NotPermitted()
            }
        if (failure != null) throw failure
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun awaitCameraProvider(): ProcessCameraProvider = try {
        providers()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Throwable) {
        throw CaptureException.Failed("the camera could not be opened")
    }

    override fun cancel() {
        val active = inFlight.get() ?: return
        finish(active, Result.failure(CaptureException.Cancelled()))
    }

    @Suppress("TooGenericExceptionCaught")
    private fun startCamera(active: ActiveScan, provider: ProcessCameraProvider, selector: CameraSelector) {
        val barcodeScanner = BarcodeScanning.getClient(qrScannerOptions())
        val analysisExecutor =
            Executors.newSingleThreadExecutor { runnable ->
                Thread(runnable, ANALYSIS_THREAD_NAME).apply { isDaemon = true }
            }
        val scanLifecycle = ScanLifecycle()
        val preview = buildPreviewUseCase(active)
        val analysis = buildAnalysisUseCase(active, barcodeScanner, analysisExecutor)

        active.preview = preview
        active.analysis = analysis
        active.lifecycle = scanLifecycle
        active.barcodeScanner = barcodeScanner
        active.analysisExecutor = analysisExecutor

        try {
            scanLifecycle.start()
            val camera = provider.bindToLifecycle(scanLifecycle, selector, preview, analysis)
            active.camera = camera
            val observer = Observer<CameraState> { state -> handleCameraState(active, state) }
            active.cameraStateObserver = observer
            camera.cameraInfo.cameraState.observe(scanLifecycle, observer)
            log.info("qr scan started")
        } catch (_: Throwable) {
            finish(active, Result.failure(CaptureException.Failed("the camera could not be opened")))
        }
    }

    private fun buildPreviewUseCase(active: ActiveScan): Preview = Preview.Builder().build().also { preview ->
        preview.setSurfaceProvider { request ->
            if (inFlight.get() === active) {
                _surfaceRequest.value = request
            } else {
                request.willNotProvideSurface()
            }
        }
    }

    private fun buildAnalysisUseCase(
        active: ActiveScan,
        barcodeScanner: BarcodeScanner,
        analysisExecutor: ExecutorService
    ): ImageAnalysis {
        val resolutionSelector =
            ResolutionSelector.Builder()
                .setResolutionStrategy(
                    ResolutionStrategy(
                        PREFERRED_ANALYSIS_SIZE,
                        ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER
                    )
                )
                .build()
        val analysis =
            ImageAnalysis.Builder()
                .setResolutionSelector(resolutionSelector)
                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                .build()
        val analyzer =
            MlKitAnalyzer(
                listOf(barcodeScanner),
                ImageAnalysis.COORDINATE_SYSTEM_ORIGINAL,
                analysisExecutor
            ) { result ->
                val barcodes = result.getValue(barcodeScanner) ?: return@MlKitAnalyzer
                for (barcode in barcodes) {
                    val raw = barcode.rawValue
                    if (!raw.isNullOrEmpty()) {
                        finish(active, Result.success(raw))
                        return@MlKitAnalyzer
                    }
                }
            }
        analysis.setAnalyzer(analysisExecutor, analyzer)
        return analysis
    }

    private fun handleCameraState(active: ActiveScan, state: CameraState) {
        if (inFlight.get() !== active) return
        val error = state.error
        when {
            error?.code == CameraState.ERROR_CAMERA_DISABLED -> {
                finish(active, Result.failure(CaptureException.Restricted()))
            }

            error?.code == CameraState.ERROR_CAMERA_FATAL_ERROR -> {
                finish(active, Result.failure(CaptureException.Failed("the camera stopped")))
            }

            state.type == CameraState.Type.PENDING_OPEN ||
                error?.code == CameraState.ERROR_CAMERA_IN_USE ||
                error?.code == CameraState.ERROR_MAX_CAMERAS_IN_USE -> {
                _interruption.value =
                    if (host.isInMultiWindowMode()) {
                        CameraInterruption.SHARED_SCREEN
                    } else {
                        CameraInterruption.IN_USE
                    }
            }

            state.type == CameraState.Type.OPEN -> {
                _interruption.value = null
            }
        }
    }

    private fun finish(target: ActiveScan, result: Result<String>) {
        if (!inFlight.compareAndSet(target, null)) return
        _surfaceRequest.value = null
        _interruption.value = null

        val cleanup =
            Runnable {
                target.cameraStateObserver?.let { observer ->
                    target.camera?.cameraInfo?.cameraState?.removeObserver(observer)
                }
                target.preview?.let { preview -> runCatching { target.provider.unbind(preview) } }
                target.analysis?.let { analysis -> runCatching { target.provider.unbind(analysis) } }
                target.lifecycle?.destroy()
                runCatching { target.barcodeScanner?.close() }
                target.analysisExecutor?.shutdown()
            }

        if (Looper.myLooper() == Looper.getMainLooper()) {
            cleanup.run()
        } else {
            Handler(Looper.getMainLooper()).post(cleanup)
        }

        if (result.isSuccess) {
            log.info("qr scan resolved")
        } else {
            log.notice("qr scan ended without a code")
        }

        if (target.continuation.isActive) {
            target.continuation.resumeWith(result)
        }
    }

    private fun resolveCameraSelector(provider: ProcessCameraProvider): CameraSelector? = when {
        runCatching { provider.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA) }.getOrDefault(false) ->
            CameraSelector.DEFAULT_BACK_CAMERA

        runCatching { provider.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA) }.getOrDefault(false) ->
            CameraSelector.DEFAULT_FRONT_CAMERA

        else -> null
    }

    private class ScanLifecycle : LifecycleOwner {
        private val registry = LifecycleRegistry(this)
        private val processLifecycle = ProcessLifecycleOwner.get().lifecycle
        private var destroyed = false

        private val processObserver =
            object : DefaultLifecycleObserver {
                override fun onStart(owner: LifecycleOwner) {
                    if (!destroyed) {
                        registry.currentState = Lifecycle.State.RESUMED
                    }
                }

                override fun onStop(owner: LifecycleOwner) {
                    if (!destroyed) {
                        registry.currentState = Lifecycle.State.CREATED
                    }
                }
            }

        override val lifecycle: Lifecycle
            get() = registry

        fun start() {
            registry.currentState =
                if (processLifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
                    Lifecycle.State.RESUMED
                } else {
                    Lifecycle.State.CREATED
                }
            processLifecycle.addObserver(processObserver)
        }

        fun destroy() {
            if (destroyed) return
            destroyed = true
            processLifecycle.removeObserver(processObserver)
            registry.currentState = Lifecycle.State.DESTROYED
        }
    }

    companion object {
        private const val ANALYSIS_THREAD_NAME = "memry-qr"
        private val PREFERRED_ANALYSIS_SIZE = Size(1280, 720)

        internal fun qrScannerOptions(): BarcodeScannerOptions = BarcodeScannerOptions.Builder()
            .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
            .build()
    }
}
