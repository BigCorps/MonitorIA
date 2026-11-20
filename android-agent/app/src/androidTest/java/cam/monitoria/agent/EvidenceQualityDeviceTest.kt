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
    @Test fun linuxFiscalCadenceRespectsPayloadBudgetAndKeepsGalleryCrisp() {
        // Previously 116s => 23 low-density frames (~5s apart).
        // Match the Linux ~1.5s cadence, with at most 64 frames per sale.
        assertEquals(64,AndroidFiscalSamplingPolicy.frameCount(116_000))
        // Fiscal frames stay high resolution but have a hard optional
        // deadline before the sale's five-minute claim expires.
        assertEquals(75_000L,FiscalMediaWorkPolicy.VISUAL_BUDGET_MS)
        assertTrue(FiscalMediaWorkPolicy.visualAllowed(1000L,2000L,76_999L))
        assertFalse(FiscalMediaWorkPolicy.visualAllowed(1000L,2000L,77_000L))
        assertFalse(FiscalMediaWorkPolicy.mayResumeAfterBoot(
            true,true,"0.2.16-private",BuildConfig.VERSION_NAME))
        assertEquals(60,AndroidFiscalSamplingPolicy.frameCount(90_000))
        assertEquals(20,AndroidFiscalSamplingPolicy.frameCount(30_000))
        assertEquals(64,AndroidFiscalSamplingPolicy.frameCount(180_000))
        for (duration in listOf(30_000L,90_000L,116_000L,180_000L)) {
            val n=AndroidFiscalSamplingPolicy.frameCount(duration)
            var prev=0L;var maxGap=0L
            for(i in 0 until n) {
                val at=AndroidFiscalSamplingPolicy.offsetMs(i,n,duration)
                assertTrue("frame offsets must be increasing",at>prev)
                maxGap=maxOf(maxGap,at-prev);prev=at
            }
            maxGap=maxOf(maxGap,duration-prev)
            assertTrue("64-frame video gap exceeds bounded target",maxGap<=2900L)
            assertTrue(AndroidFiscalSamplingPolicy.totalBytesCap(n)<=
                AndroidFiscalSamplingPolicy.REQUEST_BUDGET_BYTES)
            assertEquals(960,AndroidFiscalSamplingPolicy.maxWidth(0,n))
            assertEquals(960,AndroidFiscalSamplingPolicy.maxWidth((n-1)/2,n))
            assertEquals(960,AndroidFiscalSamplingPolicy.maxWidth(n-1,n))
            if(n>5)assertEquals(640,AndroidFiscalSamplingPolicy.maxWidth(1,n))
        }
    }
    @Test fun highResolutionStillsStayBoundedAndNeverUpscale() {
        val source=Bitmap.createBitmap(1920,1080,Bitmap.Config.ARGB_8888)
        try {
            val pixels=IntArray(1920*1080) { i ->
                val x=i%1920; val y=i/1920
                0xff000000.toInt() or
                    (((x*255/1920) and 255) shl 16) or
                    (((y*255/1080) and 255) shl 8) or ((x+y) and 255)
            }
            source.setPixels(pixels,0,1920,0,0,1920,1080)
            val event=BoundedEvidenceJpeg.encode(source,1280,120_000)
            val fiscal=BoundedEvidenceJpeg.encode(source,960,80*1024)
            val tracking=BoundedEvidenceJpeg.encode(source,640,36*1024)
            assertTrue(event.width in 480..1280)
            assertTrue(fiscal.width in 480..960)
            assertTrue(event.bytes.size in 1024..120_000)
            assertTrue(fiscal.bytes.size in 1024..(80*1024))
            assertTrue(tracking.bytes.size in 1024..(36*1024))
            assertTrue(tracking.width in 320..640)
            // A busy shelf/checkout is much harder to compress than a flat
            // color gradient. Confirm the new bounded ladder still returns
            // usable JPEGs instead of losing fiscal evidence on texture.
            val noisy=Bitmap.createBitmap(960,540,Bitmap.Config.ARGB_8888)
            try {
                var seed=0x4567abcd
                val texture=IntArray(960*540) {
                    seed=seed xor (seed shl 13)
                    seed=seed xor (seed ushr 17)
                    seed=seed xor (seed shl 5)
                    0xff000000.toInt() or (seed and 0x00ffffff)
                }
                noisy.setPixels(texture,0,960,0,0,960,540)
                val busyGallery=BoundedEvidenceJpeg.encode(noisy,960,80*1024)
                val busyTracking=BoundedEvidenceJpeg.encode(noisy,640,36*1024)
                assertTrue(busyGallery.bytes.size<=80*1024)
                assertTrue(busyTracking.bytes.size<=36*1024)
                assertTrue(busyTracking.width>=320)
            }finally{noisy.recycle()}
            val decoded=BitmapFactory.decodeByteArray(event.bytes,0,event.bytes.size)
            assertNotNull(decoded)
            assertEquals(event.width,decoded!!.width)
            assertEquals(event.height,decoded.height)
            decoded.recycle()
        }finally{source.recycle()}
    }
}
