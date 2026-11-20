package cam.monitoria.agent

import android.media.MediaExtractor
import android.media.MediaFormat
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Base64

/** Real MediaMuxer/MediaExtractor integration on emulator. The fixture is a
 * generated black H.264 baseline stream, not production/customer footage.
 */
@RunWith(AndroidJUnit4::class)
class RtmpCopyDeviceTest {
    private data class Nal(val type:Int,val data:ByteArray)
    private fun nals(bytes:ByteArray):List<Nal> {
        val result=mutableListOf<Nal>()
        var p=0
        fun length(at:Int)=when{
            at+4<=bytes.size && bytes[at]==0.toByte() && bytes[at+1]==0.toByte() &&
                bytes[at+2]==0.toByte() && bytes[at+3]==1.toByte() -> 4
            at+3<=bytes.size && bytes[at]==0.toByte() && bytes[at+1]==0.toByte() &&
                bytes[at+2]==1.toByte() -> 3
            else -> 0
        }
        while(p<bytes.size){
            val size=length(p)
            check(size>0)
            val start=p+size
            var end=start
            while(end<bytes.size && length(end)==0)end++
            check(end>start)
            result.add(Nal(bytes[start].toInt() and 31,bytes.copyOfRange(start,end)))
            p=end
        }
        return result
    }
    private fun annexB(nals:List<Nal>)=ByteArrayOutputStream().apply {
        for(n in nals){write(byteArrayOf(0,0,0,1));write(n.data)}
    }.toByteArray()

    @Test fun sourceAvcWithoutEncodingProducesPlayableMp4(){
        val ctx=InstrumentationRegistry.getInstrumentation().targetContext
        val fixture=InstrumentationRegistry.getInstrumentation().context.assets
            .open("avc-copy-synthetic.b64").bufferedReader().use{it.readText().trim()}
        val data=Base64.getDecoder().decode(fixture)
        val packets=nals(data)
        val sps=packets.first{it.type==7}.data
        val pps=packets.first{it.type==8}.data
        val aus=mutableListOf<List<Nal>>()
        var current=mutableListOf<Nal>()
        for(n in packets){
            if(n.type==9 && current.isNotEmpty()){aus.add(current);current=mutableListOf()}
            current.add(n)
        }
        if(current.isNotEmpty())aus.add(current)
        assertTrue(aus.size>=10)
        val folder=File(ctx.cacheDir,"rtmp-copy-test-${SystemClock.elapsedRealtime()}")
        val ring=RtmpAvcCopyRing(folder,AvcSequence(sps,pps,4),64,64)
        try{
            for(au in aus){
                ring.ingest(annexB(au))
                Thread.sleep(500)
            }
        }finally{ring.close()}
        assertNull(ring.failureState)
        val segments=ring.store.list()
        assertTrue("No finalized real MP4 from H264 stream copy",segments.isNotEmpty())
        assertTrue("Real source samples must cover meaningful duration",
            segments.any{it.endMs-it.startMs>=2000L})
        val first=segments.first()
        val extractor=MediaExtractor()
        try{
            extractor.setDataSource(first.file.absolutePath)
            val track=(0 until extractor.trackCount).first {
                extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)=="video/avc"
            }
            extractor.selectTrack(track)
            assertTrue("No video samples in MP4",extractor.sampleTime>=0L)
        }finally{extractor.release()}
        assertTrue(AndroidMp4Assembler.probe(first.file)>=1.0)
        folder.deleteRecursively()
    }
}
