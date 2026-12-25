package com.madad.app

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.drawable.ColorDrawable
import android.os.Bundle
import android.util.Log
import android.util.Size
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.ImageProxy
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.view.CameraController
import androidx.camera.view.LifecycleCameraController
import androidx.camera.view.PreviewView
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionOnScreen
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.colorResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.round
import androidx.compose.ui.viewinterop.AndroidView
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors

/** How the service opens the camera and gets the photo. Both are in one process, and all of this runs on the main thread. */
object PaperCamera {
    interface Listener {
        /** [shutter] and [preview] are known now. */
        fun onLaidOut()
        fun onPhoto(jpeg: ByteArray)
        fun onFailed()

        /** They left the camera, for example with the back button. */
        fun onLeft()
    }

    var listener: Listener? = null

    /** What Madad's card and button must not cover. Null while the camera is closed. */
    var shutter: IntRect? = null
    var preview: IntRect? = null

    /** Where the card ends. It gets longer with large letters, and the picture has to start below it. */
    var cardEnd by mutableIntStateOf(0)

    /** False once the service no longer needs the camera, even if the screen has not opened yet. */
    var isWanted = false
        private set
    var screen: PaperActivity? = null

    fun open(context: Context) {
        isWanted = true
        screen?.takeAnother()
            ?: context.startActivity(Intent(context, PaperActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    fun close() {
        isWanted = false
        screen?.finish()
        forget()
    }

    fun forget() {
        screen = null
        shutter = null
        preview = null
        cardEnd = 0
    }
}

/**
 * The camera, with one big button and nothing else. Madad's card floats at the top and says what to do.
 * The photo is never written to the phone's storage.
 */
class PaperActivity : ComponentActivity() {
    private lateinit var camera: LifecycleCameraController
    private val worker = Executors.newSingleThreadExecutor()

    /** The photo they took. It stands still while Madad reads it, so that they see that it worked. */
    private var taken by mutableStateOf<Bitmap?>(null)
    private var isBusy by mutableStateOf(false)

    /** False as soon as the service closed it. The screen itself takes a moment longer to go. */
    private val isOpen get() = PaperCamera.screen === this

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!PaperCamera.isWanted) return finish()
        PaperCamera.screen = this
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        window.setBackgroundDrawable(ColorDrawable(Color.BLACK))
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))

        camera = LifecycleCameraController(this).apply {
            setEnabledUseCases(CameraController.IMAGE_CAPTURE)
            imageCaptureMode = ImageCapture.CAPTURE_MODE_MAXIMIZE_QUALITY // It waits until the picture is sharp.
            imageCaptureFlashMode = ImageCapture.FLASH_MODE_AUTO
            imageCaptureResolutionSelector = ResolutionSelector.Builder()
                .setAspectRatioStrategy(AspectRatioStrategy.RATIO_4_3_FALLBACK_AUTO_STRATEGY)
                .setResolutionStrategy(ResolutionStrategy(LARGE, ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER))
                .build()
            isPinchToZoomEnabled = false
            initializationFuture.addListener({
                runCatching { initializationFuture.get() }.onFailure(::failed)
            }, mainExecutor)
            bindToLifecycle(this@PaperActivity)
        }
        setContent { CameraScreen() }
    }

    /** The last photo was not clear. */
    fun takeAnother() {
        taken = null
        isBusy = false
    }

    override fun onStop() {
        super.onStop()
        // They went somewhere else. The camera does not wait in the background.
        if (isOpen) {
            PaperCamera.forget()
            PaperCamera.listener?.onLeft()
        }
        finish()
    }

    override fun onDestroy() {
        worker.shutdown()
        super.onDestroy()
    }

    private fun failed(reason: Throwable) {
        Log.e(TAG, "The camera failed", reason)
        if (isOpen) PaperCamera.listener?.onFailed()
    }

    private fun take() {
        if (isBusy) return
        isBusy = true
        camera.takePicture(worker, object : ImageCapture.OnImageCapturedCallback() {
            override fun onCaptureSuccess(image: ImageProxy) {
                val result = runCatching { image.use(::upright).let { it to jpeg(it) } }
                runOnUiThread { result.fold({ (picture, jpeg) -> done(picture, jpeg) }, ::failed) }
            }

            override fun onError(exception: ImageCaptureException) = runOnUiThread { failed(exception) }
        })
    }

    private fun done(picture: Bitmap, jpeg: ByteArray) {
        if (!isOpen) return
        Log.i(TAG, "Photo of ${picture.width} x ${picture.height}, ${jpeg.size / 1024} KB")
        taken = picture
        PaperCamera.listener?.onPhoto(jpeg)
    }

    /** Turned the way they held the phone, and small enough to send quickly. */
    private fun upright(image: ImageProxy): Bitmap {
        val full = image.toBitmap()
        val factor = minOf(1f, MAX_SIDE / maxOf(full.width, full.height).toFloat())
        val matrix = Matrix().apply {
            postScale(factor, factor)
            postRotate(image.imageInfo.rotationDegrees.toFloat())
        }
        return Bitmap.createBitmap(full, 0, 0, full.width, full.height, matrix, true)
    }

    private fun jpeg(picture: Bitmap): ByteArray =
        ByteArrayOutputStream().also { picture.compress(Bitmap.CompressFormat.JPEG, QUALITY, it) }.toByteArray()

    @Composable
    private fun CameraScreen() = Column(
        Modifier.fillMaxSize().background(androidx.compose.ui.graphics.Color.Black).safeDrawingPadding(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        val cardEnd = with(LocalDensity.current) { (PaperCamera.cardEnd - WindowInsets.safeDrawing.getTop(this)).toDp() }
        Spacer(Modifier.height(maxOf(CARD.dp, cardEnd + 8.dp)))
        Box(Modifier.weight(1f).fillMaxWidth().onGloballyPositioned { if (isOpen) PaperCamera.preview = it.onScreen() }) {
            // The whole photo fits, so what they see is what Madad gets.
            AndroidView(
                factory = { PreviewView(it).apply { scaleType = PreviewView.ScaleType.FIT_CENTER; controller = camera } },
                modifier = Modifier.fillMaxSize(),
            )
            taken?.let { Image(it.asImageBitmap(), contentDescription = null, Modifier.fillMaxSize().background(androidx.compose.ui.graphics.Color.Black)) }
        }
        Box(
            Modifier
                .padding(vertical = 20.dp)
                .size(SHUTTER.dp)
                .alpha(if (isBusy) 0.35f else 1f)
                .onGloballyPositioned {
                    if (!isOpen) return@onGloballyPositioned
                    PaperCamera.shutter = it.onScreen()
                    PaperCamera.listener?.onLaidOut()
                }
                .border(4.dp, androidx.compose.ui.graphics.Color.White, CircleShape)
                .padding(10.dp)
                .clip(CircleShape)
                .background(androidx.compose.ui.graphics.Color.White)
                .clickable(enabled = !isBusy, onClickLabel = "फ़ोटो लीजिए", role = Role.Button, onClick = ::take),
            contentAlignment = Alignment.Center,
        ) {
            Icon(painterResource(R.drawable.ic_camera), "फ़ोटो लीजिए", Modifier.size(40.dp), tint = colorResource(R.color.madad_deep_blue))
        }
    }

    private fun LayoutCoordinates.onScreen() = IntRect(positionOnScreen().round(), size)

    private companion object {
        /** About what is needed to read the small print on a full page. */
        val LARGE = Size(2560, 1920)
        const val MAX_SIDE = 2400
        const val QUALITY = 80

        /** In dp. The least room for Madad's card above the picture, and the size of the button. */
        const val CARD = 224
        const val SHUTTER = 104
    }
}
