package cam.monitoria.agent

import android.graphics.Bitmap
import java.io.ByteArrayOutputStream
import java.time.Instant

internal data class SetupCameraImage(val bytes:ByteArray,val capturedAt:String,val width:Int,val height:Int) {
    companion object {
        fun from(bitmap:Bitmap):SetupCameraImage = ByteArrayOutputStream().use { output ->
            check(bitmap.compress(Bitmap.CompressFormat.JPEG,80,output))
            SetupCameraImage(output.toByteArray(),Instant.now().toString(),bitmap.width,bitmap.height)
        }
    }
}
