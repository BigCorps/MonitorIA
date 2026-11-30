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
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Local Intelbras RTMP publisher -> same authorized FrameSurface and MP4 ring used
 * by RTSP. The peer IP, listener IP/port and random stream key are pinned.
 * CameraService owns this source and stops it on revocation, lease expiry,
 * thermal/CPU limits and pause; no activity, Termux, cloud VM or background daemon.
 */
internal class RtmpCamera(
    context:Context,
    binding:RtmpLocalBinding?,
    onFrame:(Bitmap,Long)->Unit,
    private val failure:()->Unit,
    sampleIntervalMs:Long=1000,
    onSampleTimestamp:(Long,Long)->Unit={_,_->},
    shouldSample:(Long)->Boolean={true},
    private val videoRoot:File?=null,
    private val playback:RtmpPlaybackTarget?=null,
    private val owner:Handler=Handler(Looper.getMainLooper()),
    private val shouldRecord:()->Boolean={true}
):CameraStream {
    @Volatile override var lastFrame=0L;private set
    @Volatile override var framesObserved=0L;private set
    private val startedAt=SystemClock.elapsedRealtime()
    private val closed=AtomicBoolean(false)
    private val worker=Executors.newSingleThreadExecutor {r->
        Thread({
            if(BuildConfig.PDV_CHANNEL)android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND)
            r.run()
        },"monitoria-rtmp-ingest").apply{isDaemon=true}
    }
    @Volatile private var mediaActiveSince=0L
    @Volatile private var writeSince=0L
    private var listener:ServerSocket?=null
    @Volatile private var publisher:Socket?=null
    @Volatile private var receiverFailed=false
    @Volatile private var rtmpProgress=RtmpProgress.TCP
    @Volatile private var protocolMessage="Receptor local preparado; aguardando publicação da câmera."
    @Volatile private var inputSurface:Surface?=null
    private var decoder:MediaCodec?=null // worker thread only
    private var decodedWidth=0;private var decodedHeight=0
    @Volatile private var videoCopy:RtmpAvcCopyRing?=null
    @Volatile private var videoCopyState="video_copy_awaiting_decoded_dimensions"
    private val frameSurface:FrameSurface

    init {
        require(Looper.myLooper()==owner.looper)
        require((binding==null)!=(playback==null))
        val server=binding?.let { openReceiver(context,it) }
        listener=server
        try {
            frameSurface=FrameSurface(onFrame,
                {mono->lastFrame=mono;framesObserved++},failure,
                {surface->inputSurface=surface},sampleIntervalMs,
                // H.264 comes pre-encoded from Intelbras: remux the actual
                // AVC packet stream; do NOT invoke the SK210 video encoder.
                onSampleTimestamp,shouldSample,null,owner)
        }catch(t:Throwable){runCatching{server?.close()};throw t}
        worker.execute {
            if(playback!=null){
                try {
                    playback.open { socket ->
                        publisher=socket
                        if(closed.get())socket.close()
                    }.use { receiveVideo(it,"",playback) }
                } catch(_:Exception) {
                    if(!closed.get()){
                        receiverFailed=true
                        protocolMessage="A reprodução RTMP foi interrompida. Confira o endereço, a rede e o certificado."
                        owner.post {if(!closed.get())failure()}
                    }
                } finally { closeSource() }
                return@execute
            }
            checkNotNull(server)
            checkNotNull(binding)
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
                    if(closed.get()){candidate.close();break}
                    rtmpProgress=RtmpProgress.TCP
                    protocolMessage="Câmera conectou à porta RTMP; negociando transmissão."
                    try {
                        // Embedded publishers may pause output while keeping the
                        // same socket. Do not kill them after only 12 seconds.
                        candidate.soTimeout=60_000
                        candidate.use { receiveVideo(it,binding.streamKey,null) }
                    }catch(error:Exception){
                        // Expose only a fixed classification; never show the raw
                        // camera stream key, URL, exception or user credentials.
                        protocolMessage=when {
                            closed.get()->"Monitoramento RTMP pausado."
                            rtmpProgress==RtmpProgress.FRAME ->
                                "O envio de vídeo parou. Receptor aberto para a câmera retomar."
                            error is java.net.SocketTimeoutException ->
                                "A câmera não enviou dados RTMP por 60 s. Receptor continua aberto."
                            else -> RtmpFailureGuide.explain(rtmpProgress,error)
                        }
                    }finally{
                        closeSource()
                    }
                }
            }catch(_:Exception){
                if(!closed.get()){
                    receiverFailed=true
                    protocolMessage="Receptor RTMP interrompido; tentando recuperar a porta."
                    owner.post {if(!closed.get())failure()}
                }
            }finally{runCatching{server?.close()}}
        }
    }

    private fun openReceiver(context:Context,binding:RtmpLocalBinding):ServerSocket {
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
        return ServerSocket(binding.port,1,ip).also{it.soTimeout=2000}
    }

    private fun receiveVideo(camera:Socket,key:String,remote:RtmpPlaybackTarget?) {
        var current:AvcSequence?=null
        val protocol=RtmpIngestProtocol(key,
            onAvc={seq->
                // Repeated identical AVC configuration is normal
                // on some Intelbras RTMP firmwares. Only a real
                // parameter-set change closes the current MP4.
                val unchanged=current?.let {
                    it.sps.contentEquals(seq.sps) &&
                    it.pps.contentEquals(seq.pps) &&
                    it.nalLength==seq.nalLength
                } ?:false
                if(!unchanged){
                    mediaWork {videoCopy?.close();videoCopy=null;closeDecoder()}
                    decodedWidth=0;decodedHeight=0
                    videoCopyState="video_copy_awaiting_decoded_dimensions"
                }
                current=seq
            },
            onFrame=frame@{packet,_->
                if(closed.get())return@frame
                val seq=current?:return@frame
                mediaWork {
                if(decoder==null){
                    val target=inputSurface?:return@mediaWork
                    if(!openDecoder(seq,target))return@mediaWork
                }
                process(packet)
                if(videoRoot!=null && !shouldRecord()){
                    videoCopy?.close();videoCopy=null
                    if(videoCopyState!="video_copy_muxer_failed")videoCopyState="video_resource_paused"
                }else if(videoRoot!=null && decodedWidth>0 && decodedHeight>0){
                    if(videoCopy==null && videoCopyState!="video_copy_muxer_failed"){
                        try{
                            videoCopy=RtmpAvcCopyRing(videoRoot,seq,decodedWidth,decodedHeight)
                            videoCopyState="video_awaiting_closed_segment"
                        }catch(_:Exception){videoCopyState="video_copy_muxer_failed"}
                    }
                    videoCopy?.ingest(packet)
                    videoCopy?.failureState?.let{videoCopyState=it}
                }
                }
            },
            onProgress={progress->
                rtmpProgress=progress
                protocolMessage=when(progress){
                    RtmpProgress.TCP->"Câmera conectada ao receptor RTMP."
                    RtmpProgress.HANDSHAKE->"Negociação RTMP concluída."
                    RtmpProgress.CONNECT->"RTMP conectado; aguardando publicação autorizada."
                    RtmpProgress.PUBLISH->"Publicação RTMP aceita; aguardando H.264."
                    RtmpProgress.AVC->"Configuração de vídeo H.264 recebida."
                    RtmpProgress.FRAME->"Quadros RTMP chegando; aguardando decodificação."
                    RtmpProgress.HEVC->"A câmera anunciou H.265, ainda não homologado neste PDV."
                }
            })
        val input=camera.getInputStream()
        val socketOutput=camera.getOutputStream()
        val output=if(owner.looper==Looper.getMainLooper())socketOutput else object:OutputStream(){
            // SO_TIMEOUT bounds reads only. The service closes the pinned
            // socket if this write cannot complete within its budget.
            private inline fun writeBounded(write:()->Unit){
                writeSince=SystemClock.elapsedRealtime()
                try {write()} finally {writeSince=0L}
            }
            override fun write(value:Int)=writeBounded {socketOutput.write(value)}
            override fun write(bytes:ByteArray,offset:Int,length:Int)=writeBounded {socketOutput.write(bytes,offset,length)}
            override fun flush()=writeBounded {socketOutput.flush()}
        }
        if(remote==null)protocol.run(input,output) else protocol.play(input,output,remote)
    }

    private inline fun mediaWork(work:()->Unit){
        mediaActiveSince=SystemClock.elapsedRealtime()
        try {work()} finally {mediaActiveSince=0L}
    }

    private fun closeSource() {
        try {mediaWork {try {videoCopy?.close()} finally {videoCopy=null;closeDecoder()}}}
        finally {publisher=null}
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
        owner.post {if(!closed.get())failure()};false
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
                    decodedWidth=fmt.getInteger(MediaFormat.KEY_WIDTH)
                    decodedHeight=fmt.getInteger(MediaFormat.KEY_HEIGHT)
                    frameSurface.updateVideoSize(decodedWidth,decodedHeight,15)
                }
            }
        }catch(_:Exception) {
            closeDecoder()
            owner.post {if(!closed.get())failure()}
        }
    }
    private fun closeDecoder(){
        val codec=decoder;decoder=null
        runCatching{codec?.stop()};runCatching{codec?.release()}
    }
    private fun condition(now:Long)=RtmpReceiverRecovery.condition(
        receiverFailed,publisher!=null,lastFrame>0,now-(if(lastFrame==0L)startedAt else lastFrame))
    /** Keep listener bound across temporary frame gaps. CameraService still
     * marks this camera offline once frames exceed 15 s without data.
     */
    override fun releaseFailed()=frameSurface.releaseFailed()
    override fun stalledStage(now:Long):String? =
        when {
            PdvConnectivityGuard.workStalled(writeSince,now,12_000L)->"rtmp_write_stalled"
            PdvConnectivityGuard.workStalled(mediaActiveSince,now)->"rtmp_native"
            else->frameSurface.stalledStage(now)
        }
    override fun stalled(now:Long)=receiverFailed ||
        (playback!=null && now-(if(lastFrame==0L)startedAt else lastFrame)>18_000L)
    override fun connectionHint():String = if(playback!=null)
        if(lastFrame>0 && SystemClock.elapsedRealtime()-lastFrame<15_000L) "Vídeo RTMP recebido." else
            "Aguardando imagem da fonte RTMP. Confira rede e endereço."
        else when(condition(SystemClock.elapsedRealtime())){
        RtmpReceiverCondition.RECEIVER_FAILED ->
            "O receptor RTMP falhou; aguardando reinício controlado do Agent."
        RtmpReceiverCondition.AWAITING_CAMERA ->
            "Receptor RTMP ativo, mas a Intelbras não está publicando. Confira a transmissão no Mibo Smart."
        RtmpReceiverCondition.CAMERA_CONNECTED_NO_FRAMES -> protocolMessage
        RtmpReceiverCondition.FRAMES_RECENT -> "Quadros RTMP chegando ao Android."
    }
    override fun excessiveFrameRate()=false
    override fun videoState():String=videoCopy?.state()?:videoCopyState
    override fun canProvideClip():Boolean=(videoCopy?.lastFinalizedAtMs ?: 0L)>0L
    override fun buildSaleMp4(startMs:Long,endMs:Long,requestId:String,workdir:File,
                              keepWorking:()->Boolean):AndroidMp4Assembler.Clip {
        val ring=videoCopy?:error("video_copy_not_ready")
        return ring.clip(startMs,endMs,requestId,workdir,keepWorking)
    }
    override fun awaitReleased(timeoutMs:Long):Boolean {
        val deadline=SystemClock.elapsedRealtime()+timeoutMs
        return worker.awaitTermination(timeoutMs,TimeUnit.MILLISECONDS) &&
            frameSurface.awaitReleased((deadline-SystemClock.elapsedRealtime()).coerceAtLeast(0L))
    }
    override fun release(){
        if(!closed.compareAndSet(false,true))return
        runCatching{publisher?.close()}
        runCatching{listener?.close()}
        worker.shutdownNow()
        frameSurface.release()
    }
}
