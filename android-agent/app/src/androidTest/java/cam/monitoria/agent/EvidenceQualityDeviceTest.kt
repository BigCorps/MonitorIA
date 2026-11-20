package cam.monitoria.agent

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Real Android JPEG encode/decode at the exact bounded evidence budgets. */
@RunWith(AndroidJUnit4::class)
class EvidenceQualityDeviceTest {
    @Test fun highResolutionStillsStayBoundedAndNeverUpscale() {
        val source=Bitmap.createBitmap(1920,1080,Bitmap.Config.ARGB_8888)
        try {
            for(y in 0 until 1080 step 20) {
                for(x in 0 until 1920 step 20) {
                    val value=0xff000000.toInt() or
                        (((x*255/1920) and 255) shl 16) or
                        (((y*255/1080) and 255) shl 8) or ((x+y) and 255)
                    for(yy in y until (y+20).coerceAtMost(1080))
                        for(xx in x until (x+20).coerceAtMost(1920))
                            source.setPixel(xx,yy,value)
                }
            }
            val event=BoundedEvidenceJpeg.encode(source,1280,120_000)
            val fiscal=BoundedEvidenceJpeg.encode(source,960,80*1024)
            assertTrue(event.width in 480..1280)
            assertTrue(fiscal.width in 480..960)
            assertTrue(event.bytes.size in 1024..120_000)
            assertTrue(fiscal.bytes.size in 1024..(80*1024))
            val decoded=BitmapFactory.decodeByteArray(event.bytes,0,event.bytes.size)
            assertNotNull(decoded)
            assertEquals(event.width,decoded!!.width)
            assertEquals(event.height,decoded.height)
            decoded.recycle()
        }finally{source.recycle()}
    }
}
