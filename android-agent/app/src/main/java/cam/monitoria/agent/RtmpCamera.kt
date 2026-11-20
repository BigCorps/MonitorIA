package cam.monitoria.agent

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaCodec
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Surface
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Local Intelbras RTMP publisher -> same authorized FrameSurface and MP4 ring used
 * by RTSP. The peer IP, listener IP/port and random stream key are pinned.
 * CameraService owns this source and stops it on revocation, lease expiry,
 * thermal/CPU limits and pause; no activity, Termux, cloud VM or background daemon.
 */
internal class RtmpCamera(
    context:Context,
    private val binding:RtmpLocalBinding,
    onFrame:(Bitmap,Long)->Unit,
    private val failure:()->Unit,
    sampleIntervalMs:Long=1000,
    onSampleTimestamp:(Long,Long)->Unit={_,_->},
    shouldSample:(Long)->Boolean={true},
    videoRoot:File?=null
):CameraStream {
    @Volatile override var lastFrame=0L;private set
    @Volatile override var framesObserved=0L;private set
    private val startedAt=SystemClock.elapsedRealtime()
    private val closed=AtomicBoolean(false)
    private val worker=Executors.newSingleThreadExecutor {r->
        Thread(r,"monitoria-rtmp-ingest").apply{isDaemon=true}
    }
    private val main=Handler(Looper.getMainLooper())
    private var listener:ServerSocket?=null
    @Volatile private var publisher:Socket?=null
    @Volatile private var inputSurface:Surface?=null
    private var decoder:MediaCodec?=null // worker thread only
    private val frameSurface:FrameSurface

    init {
        require(Looper.myLooper()==Looper.getMainLooper())
        val local=LocalLanDiscovery(context).localReceiverAddress()
            ?:error("local_receiver_network_missing")
        require(local.first==binding.receiverIp &&
            LanSubnet.contains(local.first,local.second,binding.publisherIp))
            {"local_receiver_ip_changed"}
        val bytes=LanSubnet.value(binding.receiverIp)?:error("invalid_receiver")
        val ip=InetAddress.getByAddress(byteArrayOf(
            (bytes ushr 24).toByte(),(bytes ushr 16).toByte(),
            (bytes ushr 8).toByte(),bytes.toByte()))
        // A foreign port owner is fatal: never assume a different camera is safe.
        val server=ServerSocket(binding.port,1,ip).also{it.soTimeout=2000}
        listener=server
        try {
            frameSurface=FrameSurface(onFrame,
                {mono->lastFrame=mono;framesObserved++},failure,
                {surface->inputSurface=surface},sampleIntervalMs,
                onSampleTimestamp,shouldSample,videoRoot)
        }catch(t:Throwable){runCatching{server.close()};throw t}
        worker.execute {
            try {
                while(!closed.get()) {
                    val candidate=try{server.accept()}
                        catch(_:java.net.SocketTimeoutException){continue}
                    if(closed.get()){candidate.close();break}
                    // Restrict to the camera whose image the operator verified.
                    if(candidate.inetAddress.hostAddress!=binding.publisherIp){
                        candidate.close();continue
                    }
                    publisher=candidate
                    try {
                        candidate.soTimeout=12_000
                        candidate.use {camera->
                            var current:AvcSequence?=null
                            val protocol=RtmpIngestProtocol(binding.streamKey,
                                onAvc={current=it},
                                onFrame=frame@{packet,_->
                                    if(closed.get())return@frame
                                    val seq=current?:return@frame
                                    if(decoder==null){
                                        val target=inputSurface?:return@frame
                                        if(!openDecoder(seq,target))return@frame
                                    }
                                    process(packet)
                                })
                            protocol.run(camera.getInputStream(),camera.getOutputStream())
                        }
                    }catch(_:Exception){
                        // Socket loss or camera reconnection, never log a private URL
                        // or leak the stream key into service status.
                    }finally{
                        closeDecoder()
                        publisher=null
                    }
                }
            }catch(_:Exception){
                if(!closed.get())main.post { if(!closed.get())failure() }
            }finally{runCatching{server.close()}}
        }
    }

    private fun openDecoder(seq:AvcSequence,target:Surface):Boolean = try{
        val codec=MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.firstOrNull{
            !it.isEncoder && it.isHardwareAccelerated &&
                it.supportedTypes.any{t->t.equals("video/avc",true)}
        } ?:error("avc_hardware_decoder_unavailable")
        val instance=MediaCodec.createByCodecName(codec.name)
        try {
            val format=MediaFormat.createVideoFormat("video/avc",640,360).apply {
                setByteBuffer("csd-0",ByteBuffer.wrap(byteArrayOf(0,0,0,1)+seq.sps))
                setByteBuffer("csd-1",ByteBuffer.wrap(byteArrayOf(0,0,0,1)+seq.pps))
            }
            instance.configure(format,target,null,0)
            instance.start();decoder=instance;true
        }catch(e:Exception){runCatching{instance.release()};throw e}
    }catch(_:Exception){
        main.post {if(!closed.get())failure()};false
    }

    private fun process(sample:ByteArray){
        val codec=decoder?:return
        try{
            val slot=codec.dequeueInputBuffer(10_000)
            if(slot>=0){
                val buffer=codec.getInputBuffer(slot)
                if(buffer!=null && sample.size<=buffer.capacity()){
                    buffer.clear();buffer.put(sample)
                    codec.queueInputBuffer(slot,0,sample.size,SystemClock.elapsedRealtimeNanos()/1000L,0)
                }else codec.queueInputBuffer(slot,0,0,0,0)
            }
            val info=MediaCodec.BufferInfo()
            repeat(4){
                val output=codec.dequeueOutputBuffer(info,0)
                if(output>=0) codec.releaseOutputBuffer(output,info.size>0)
                else if(output==MediaCodec.INFO_OUTPUT_FORMAT_CHANGED){
                    val fmt=codec.outputFormat
                    frameSurface.updateVideoSize(fmt.getInteger(MediaFormat.KEY_WIDTH),
                        fmt.getInteger(MediaFormat.KEY_HEIGHT),15)
                }
            }
        }catch(_:Exception) {
            closeDecoder()
            main.post {if(!closed.get())failure()}
        }
    }
    private fun closeDecoder(){
        val codec=decoder;decoder=null
        runCatching{codec?.stop()};runCatching{codec?.release()}
    }
    override fun stalled(now:Long)=now-(if(lastFrame==0L)startedAt else lastFrame)>15_000
    override fun excessiveFrameRate()=false
    override fun videoState()=frameSurface.videoState()
    override fun buildSaleMp4(startMs:Long,endMs:Long,requestId:String,workdir:File)=
        frameSurface.assembleVideoClip(startMs,endMs,requestId,workdir)
    override fun release(){
        if(!closed.compareAndSet(false,true))return
        runCatching{publisher?.close()}
        runCatching{listener?.close()}
        worker.shutdownNow()
        frameSurface.release()
    }
}
