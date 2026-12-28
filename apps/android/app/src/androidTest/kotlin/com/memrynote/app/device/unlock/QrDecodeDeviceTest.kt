package com.memrynote.app.device.unlock

import android.graphics.Bitmap
import android.graphics.Color
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.common.InputImage
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.memrynote.app.seams.QrCodeScanner
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class QrDecodeDeviceTest {
    @Test
    fun mlKitDecodesLinkingShapedQrPayloadVerbatim() {
        val payload =
            """{"v":1,"sessionId":"0195c8b0-8c3b-7b8e-9a4e-1b2c3d4e5f60",""" +
                """"ephemeralPublicKey":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",""" +
                """"linkingSecret":"BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB="}"""

        val bitmap = renderQrBitmap(payload, sizePx = 512)
        val scanner = BarcodeScanning.getClient(QrCodeScanner.qrScannerOptions())
        try {
            val barcodes = Tasks.await(scanner.process(InputImage.fromBitmap(bitmap, 0)))
            val decoded = barcodes.firstNotNullOfOrNull { it.rawValue }
            assertEquals(payload, decoded)
        } finally {
            scanner.close()
            bitmap.recycle()
        }
    }

    private fun renderQrBitmap(content: String, sizePx: Int): Bitmap {
        val hints = mapOf(EncodeHintType.MARGIN to 4)
        val matrix = QRCodeWriter().encode(content, BarcodeFormat.QR_CODE, sizePx, sizePx, hints)
        val pixels = IntArray(sizePx * sizePx)
        for (y in 0 until sizePx) {
            val rowOffset = y * sizePx
            for (x in 0 until sizePx) {
                pixels[rowOffset + x] = if (matrix[x, y]) Color.BLACK else Color.WHITE
            }
        }
        return Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888).apply {
            setPixels(pixels, 0, sizePx, 0, 0, sizePx, sizePx)
        }
    }
}
