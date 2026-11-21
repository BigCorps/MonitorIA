package cam.monitoria.agent

import android.media.MediaCodec
import android.media.MediaFormat
import android.media.MediaMuxer
import android.os.SystemClock
import java.io.Closeable
import java.io.File
import java.nio.ByteBuffer
import kotlin.math.abs

/** AVCC arrives from the authenticated LAN publisher. Do not send SPS/PPS
 * to MediaMuxer as samples: they are codec-specific data in MediaFormat.
 * Only genuine AVC video access units with a VCL NAL may be written.
 */
internal object RtmpAvcCopyPolicy {
    data class AccessUnit(val bytes:ByteArray,val keyframe:Boolean)
    fun inspect(annexB:ByteArray):AccessUnit? {
        if(annexB.size !in 6..1_200_000)return null
        val kept=java.io.ByteArrayOutputStream(annexB.size)
        var p=0
        var nals=0
        var vcl=false
        var idr=false
        fun start(at:Int)=at+4<=annexB.size &&
            annexB[at]==0.toByte() && annexB[at+1]==0.toByte() &&
            annexB[at+2]==0.toByte() && annexB[at+3]==1.toByte()
        if(!start(0))return null
        while(p<annexB.size){
            if(!start(p))return null
            val dataStart=p+4
            if(dataStart>=annexB.size)return null
            var next=dataStart
            while(next<annexB.size && !start(next))next++
            val type=annexB[dataStart].toInt() and 31
            if(++nals>160 || next<=dataStart)return null
            if(type==1||type==5||type==6){
                kept.write(annexB,p,next-p)
                if(type==1||type==5)vcl=true
                if(type==5)idr=true
            }else if(type !in listOf(7,8,9))return null
            p=next
        }
        if(!vcl || kept.size()==0)return null
        return AccessUnit(kept.toByteArray(),idr)
    }
    fun canStart(key:Boolean,deltaMs:Long):Boolean = key && deltaMs>=0
    fun boundary(key:Boolean,ageMs:Long):Boolean = key && ageMs>=3000
}

/** Lossless stream copy: RTMP H.264 -> finalized short MP4 segments.
 * Avoids hardware/software encoding on the SK210. Every segment starts
 * with an actual IDR; gaps remain gaps, never fabricated coverage.
 *
 * All writer methods are on the single RTMP worker. A clip assembler
 * accesses only atomically finalized segments through VideoSegmentStore.
 */
internal class RtmpAvcCopyRing(private val root:File,
                               private val sequence:AvcSequence,
                               width:Int,height:Int):Closeable {
    val store=VideoSegmentStore(root)
    private val format=MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC,width,height).apply {
        setByteBuffer("csd-0",ByteBuffer.wrap(byteArrayOf(0,0,0,1)+sequence.sps))
        setByteBuffer("csd-1",ByteBuffer.wrap(byteArrayOf(0,0,0,1)+sequence.pps))
    }
    private var muxer:MediaMuxer?=null
    private var writing:File?=null
    private var track=0
    private var fromWallMs=0L
    private var fromMonoMs=0L
    private var lastMonoMs=0L
    private var lastWallMs=0L
    private var lastPruneAtMs=0L
    private var closed=false
    @Volatile var lastFinalizedAtMs:Long=0L
        private set
    @Volatile var failureState:String?=null
        private set
    init {
        require(width in 32..3840 && height in 32..2160 && width%2==0 && height%2==0)
        store.discardAbandonedPartialFiles()
    }

    fun ingest(annexB:ByteArray,monoMs:Long=SystemClock.elapsedRealtime()){
        if(closed || failureState!=null)return
        val sample=RtmpAvcCopyPolicy.inspect(annexB)?:return
        if(muxer==null){
            if(!RtmpAvcCopyPolicy.canStart(sample.keyframe,monoMs))return
            open(monoMs)
        }else if(RtmpAvcCopyPolicy.boundary(sample.keyframe,monoMs-fromMonoMs)){
            finish()
            open(monoMs)
        }
        try{
            val pts=((monoMs-fromMonoMs)*1000L).coerceAtLeast(0L)
            require(monoMs>=lastMonoMs && pts<120_000_000L){"video_copy_timing_invalid"}
            val info=MediaCodec.BufferInfo().apply {
                set(0,sample.bytes.size,pts,
                    if(sample.keyframe)MediaCodec.BUFFER_FLAG_KEY_FRAME else 0)
            }
            muxer!!.writeSampleData(track,ByteBuffer.wrap(sample.bytes),info)
            lastMonoMs=monoMs
            lastWallMs=System.currentTimeMillis()
            if(lastWallMs-lastPruneAtMs>30_000){store.prune(lastWallMs);lastPruneAtMs=lastWallMs}
        }catch(_:Exception){
            failureState="video_copy_muxer_failed"
            releaseWriterWithoutPublishing()
        }
    }
    private fun open(monoMs:Long){
        require(!closed && muxer==null)
        // Source clock must be trusted for fiscal evidence.
        val now=System.currentTimeMillis()
        val file=File(root,"seg-$now.writing")
        try{
            val created=MediaMuxer(file.absolutePath,MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            try{
                track=created.addTrack(format)
                created.start()
            }catch(t:Throwable){created.release();throw t}
            muxer=created
            writing=file
            fromWallMs=now
            fromMonoMs=monoMs
            lastMonoMs=monoMs
            lastWallMs=now
        }catch(_:Exception){
            file.delete()
            failureState="video_copy_muxer_failed"
        }
    }
    private fun finish(){
        val active=muxer?:return
        val file=writing
        muxer=null;writing=null
        try{
            active.stop()
            active.release()
            if(file!=null && file.length()>=512 && lastMonoMs>fromMonoMs){
                val to=fromWallMs+(lastMonoMs-fromMonoMs)+1
                val dest=File(root,"seg-$fromWallMs-$to.mp4")
                check(file.renameTo(dest)){"video_segment_rename_failed"}
                lastFinalizedAtMs=System.currentTimeMillis()
            }else file?.delete()
        }catch(_:Exception){
            runCatching{active.release()}
            file?.delete()
            failureState="video_copy_muxer_failed"
        }
    }
    private fun releaseWriterWithoutPublishing(){
        val active=muxer
        muxer=null
        runCatching{active?.stop()}
        runCatching{active?.release()}
        writing?.delete();writing=null
    }
    fun state():String = when {
        failureState!=null -> failureState!!
        lastFinalizedAtMs>0 && System.currentTimeMillis()-lastFinalizedAtMs in 0..15_000 -> "recording"
        else -> "video_awaiting_closed_segment"
    }
    fun clip(startMs:Long,endMs:Long,requestId:String,workdir:File,
             keepWorking:()->Boolean):AndroidMp4Assembler.Clip {
        require(requestId.matches(Regex("[a-fA-F0-9-]{36}")))
        val deadline=SystemClock.elapsedRealtime()+12_000
        while(SystemClock.elapsedRealtime()<deadline) {
            if(!keepWorking())throw VideoWorkPaused()
            if((store.list().lastOrNull()?.endMs ?: 0)>=endMs-1500)break
            Thread.sleep(150)
        }
        return AndroidMp4Assembler.assemble(store,startMs,endMs,File(workdir,"clip.mp4"),keepWorking)
    }
    override fun close(){
        if(closed)return
        closed=true
        if(failureState==null)finish() else releaseWriterWithoutPublishing()
    }
}
