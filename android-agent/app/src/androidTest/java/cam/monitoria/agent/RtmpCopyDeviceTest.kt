package cam.monitoria.agent

import android.media.MediaExtractor
import android.media.MediaFormat
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.Base64

/** Verifies Android's real MP4 muxer with actual, deterministic encoded H.264
 * SPS/PPS, IDR and P samples generated from a synthetic black test source.
 * No proprietary or client video is used, and no H.264 encoder is needed.
 */
@RunWith(AndroidJUnit4::class)
class RtmpCopyDeviceTest {
    private fun decoded(value:String)=Base64.getDecoder().decode(value)
    private fun sample(nal:ByteArray)=byteArrayOf(0,0,0,1)+nal

    @Test fun sourceAvcWithoutEncodingProducesPlayableMp4(){
        val ctx=InstrumentationRegistry.getInstrumentation().targetContext
        val sequence=AvcSequence(
            decoded("Z0LACtoQmwEQAAADABAAAAMAQPEiag=="),
            decoded("aM4BNyA="),4)
        val idr=sample(decoded("ZYiEBT///w9FAAEDHyak5OtV11111111114="))
        val delta=sample(decoded("QZogFPCM"))
        val folder=File(ctx.cacheDir,"rtmp-copy-test-${SystemClock.elapsedRealtime()}")
        val ring=RtmpAvcCopyRing(folder,sequence,64,64)
        try {
            repeat(12){i->
                ring.ingest(if(i%2==0)idr else delta)
                Thread.sleep(500)
            }
        }finally{ring.close()}
        assertNull(ring.failureState)
        val segments=ring.store.list()
        assertTrue("No finalized MP4 from original H264 samples",segments.isNotEmpty())
        assertTrue("Source samples did not cover video time",
            segments.any{it.endMs-it.startMs>=2000L})
        val first=segments.first()
        val extractor=MediaExtractor()
        try {
            extractor.setDataSource(first.file.absolutePath)
            val track=(0 until extractor.trackCount).first{
                extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)=="video/avc"
            }
            extractor.selectTrack(track)
            assertTrue("MP4 has no original AVC samples",extractor.sampleTime>=0L)
        }finally{extractor.release()}
        assertTrue(AndroidMp4Assembler.probe(first.file)>=1.0)
        // Regression guard for the actual fiscal-video path, not only the
        // individual 3-second ring segments. A sale is only ready after
        // the MP4 assembler produces a complete, probeable file.
        val assembled=AndroidMp4Assembler.assemble(
            ring.store,first.startMs,segments.last().endMs,File(folder,"sale.mp4"))
        assertTrue(assembled.file.isFile && assembled.file.length()>=512L)
        assertTrue(assembled.actualDurationSeconds>0.0)
        assertTrue(AndroidMp4Assembler.probe(assembled.file)>0.0)
        folder.deleteRecursively()
    }
}
