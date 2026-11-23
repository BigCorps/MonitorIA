package cam.monitoria.agent

import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Bitmap
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Surface
import android.widget.Button
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.ByteBuffer
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Standalone, explicitly started 5-minute local RTMP preview.
 * No CameraService, tenant, site, media upload, SQLite, AI or paid backend call.
 */
internal class LocalRtmpPreview(private val activity:Activity, private val onUseVerified:(String,String,SetupCameraImage?)->Unit={_,_,_->}) {
    private val ui=Handler(Looper.getMainLooper())
    private val worker=Executors.newSingleThreadExecutor()
    private val closed=AtomicBoolean(false)
    private val secret=ByteArray(24).also {SecureRandom().nextBytes(it)}
    private val key=Base64.getUrlEncoder().withoutPadding().encodeToString(secret)
    private var socket:ServerSocket?=null
    private var publisher:Socket?=null
    @Volatile private var decoder:MediaCodec?=null
    private var frameSurface:FrameSurface?=null
    @Volatile private var surface:Surface?=null
    private var previewBitmap:Bitmap?=null
    private var dialog:AlertDialog?=null
    private lateinit var note:TextView
    private lateinit var preview:ImageView
    private lateinit var confirmButton:Button
    @Volatile private var verifiedPublisherIp:String?=null
    @Volatile private var connectedPublisherIp:String?=null
    @Volatile private var frames=0
    @Volatile private var decoderProblem=false
    private val deadline=SystemClock.elapsedRealtime()+300_000L
    private lateinit var endpoint:String
    private fun status(message:String) {
        ui.post {if(!closed.get() && dialog?.isShowing==true)note.text=message}
    }
    fun show() {
        check(Looper.myLooper()==Looper.getMainLooper())
        val network=LocalLanDiscovery(activity).localReceiverAddress()
        if(network==null) {
            AlertDialog.Builder(activity).setTitle("Receber vídeo nesta rede")
                .setMessage("O PDV precisa estar conectado à mesma rede Wi-Fi ou Ethernet da câmera.")
                .setPositiveButton("Fechar",null).show()
            return
        }
        val (ip,prefix)=network
        // Binding to this interface (not 0.0.0.0) avoids mobile/VPN exposure.
        val host=InetAddress.getByAddress(ip.split('.').map{it.toInt().toByte()}.toByteArray())
        val listener=runCatching {
            ServerSocket(1935,1,host).also{it.soTimeout=3000}
        }.recoverCatching {
            ServerSocket(1945,1,host).also{it.soTimeout=3000}
        }.getOrElse {
            AlertDialog.Builder(activity).setTitle("Receber vídeo nesta rede")
                .setMessage("Não foi possível reservar uma porta local. Confira permissões do PDV e outros aplicativos de vídeo.")
                .setPositiveButton("Fechar",null).show()
            return
        }
        socket=listener
        endpoint="rtmp://$ip:${listener.localPort}/live/$key"
        val root=LinearLayout(activity).apply{orientation=LinearLayout.VERTICAL;setPadding(24,20,24,12)}
        note=TextView(activity).apply{
            text="Servidor temporário ativo. Configure a câmera para publicar no endereço desta sessão. Nenhuma imagem foi recebida."
            textSize=15f
        }
        val addr=TextView(activity).apply {
            text="PDV na rede: $ip\nPorta: ${listener.localPort}\nChave temporária de transmissão: oculta"
            textSize=14f
        }
        val copy=Button(activity).apply {
            text="Copiar endereço para configurar a Intelbras"
            setOnClickListener {
                val clipboard=activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                clipboard.setPrimaryClip(ClipData.newPlainText("Destino de vídeo da câmera",endpoint))
                status("Endereço copiado. Configure a transmissão personalizada na Intelbras e mantenha esta tela aberta.")
            }
        }
        val showLink=Button(activity).apply{
            text="Mostrar endereço completo (uso temporário)"
            setOnClickListener {
                AlertDialog.Builder(activity).setTitle("Destino temporário do vídeo")
                    .setMessage(endpoint+"\n\nUse somente no aplicativo autorizado da câmera. O endereço deixa de funcionar ao fechar o teste.")
                    .setPositiveButton("Fechar",null).show()
            }
        }
        preview=ImageView(activity).apply{
            minimumHeight=190
            adjustViewBounds=true
            scaleType=ImageView.ScaleType.FIT_CENTER
        }
        confirmButton=Button(activity).apply{
            text="Usar esta fonte para a câmera autorizada"
            isEnabled=false
            setOnClickListener{
                val peer=verifiedPublisherIp
                if(frames>0 && peer!=null && !closed.get()){
                    // The MainActivity independently requires explicit camera-name
                    // matching and pausing the existing service before persisting.
                    val image=if(BuildConfig.PDV_CHANNEL)null else previewBitmap?.let {
                        runCatching {SetupCameraImage.from(it)}.getOrNull()
                    }
                    close()
                    onUseVerified(endpoint,peer,image)
                }
            }
        }
        root.addView(note);root.addView(addr);root.addView(copy);root.addView(showLink)
        root.addView(preview,LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT,230))
        root.addView(confirmButton)
        dialog=AlertDialog.Builder(activity).setTitle("Vídeo direto no Android • teste local")
            .setView(root)
            .setNegativeButton("Encerrar sem salvar",null)
            .create()
        dialog!!.setOnDismissListener{close()}
        dialog!!.show()
        try {
            frameSurface=FrameSurface(
                {bitmap,_->
                    ui.post {
                        if(closed.get()||frames>0)bitmap.recycle()
                        else{
                            frames++
                            verifiedPublisherIp=connectedPublisherIp
                            confirmButton.isEnabled=verifiedPublisherIp!=null
                            previewBitmap=bitmap
                            preview.setImageBitmap(bitmap)
                            note.text="Imagem real recebida no PDV por transmissão local! Confirme visualmente que é a câmera correta. Nenhum cadastro fiscal foi alterado."
                        }
                    }
                },{_ -> },{status("O aparelho não conseguiu preparar a imagem. Confira compatibilidade H.264.")},
                {renderSurface->surface=renderSurface},
                sampleIntervalMs=1000,
                videoRoot=null
            )
        }catch (_:Exception) {
            status("Os recursos de vídeo do PDV estão ocupados. Interrompa este teste e verifique o uso do equipamento.")
            listener.close()
            return
        }
        worker.execute {
            try{
                while(!closed.get() && SystemClock.elapsedRealtime()<deadline && frames==0){
                    val client=try{listener.accept()}catch (_:java.net.SocketTimeoutException){continue}
                    if(!LanSubnet.contains(ip,prefix,client.inetAddress.hostAddress.orEmpty())){
                        client.close();continue
                    }
                    publisher=client
                    connectedPublisherIp=client.inetAddress.hostAddress
                    client.soTimeout=12_000
                    client.use {incoming ->
                        var cfg:AvcSequence?=null
                        var begun=false
                        var stage=RtmpProgress.TCP
                        decoderProblem=false
                        status("A conexão chegou ao PDV. Verificando negociação RTMP…")
                        runCatching{
                            RtmpIngestProtocol(key,
                                onAvc={v->cfg=v;status("Vídeo H.264 identificado. Preparando imagem no Android…")},
                                onFrame=frame@{video,_->
                                    if(closed.get())return@frame
                                    val c=cfg?:return@frame
                                    if(!begun){
                                        val target=surface
                                        if(target!=null){
                                            begun=initDecoder(c,target)
                                        }
                                    }
                                    if(begun)decode(video)
                                },
                                onState={status(it)},
                                onProgress={stage=it}
                            ).run(incoming.getInputStream(),incoming.getOutputStream())
                        }.onFailure { error ->
                            if(!closed.get()&&frames==0) {
                                val cause=if(decoderProblem)
                                    "O vídeo chegou, mas houve falha no decodificador H.264 deste Android."
                                else RtmpFailureGuide.explain(stage,error)
                                status(cause)
                            }
                        }
                        releaseDecoder()
                    }
                    publisher=null
                }
                if(!closed.get()&&frames==0)status("Teste encerrado sem imagem. Confira se a câmera está publicando H.264 no endereço local informado.")
            }catch (_:Exception){
                if(!closed.get())status("O teste foi interrompido. Verifique a rede e a transmissão da câmera.")
            }finally{runCatching{listener.close()}}
        }
        ui.postDelayed({
            if(!closed.get() && SystemClock.elapsedRealtime()>=deadline) {
                status("Tempo do teste encerrado. Inicie novamente para gerar um novo endereço temporário.")
                runCatching{socket?.close()};runCatching{publisher?.close()}
            }
        },300_100)
    }
    private fun initDecoder(avc:AvcSequence,target:Surface):Boolean = try {
        val name=MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.firstOrNull{
            !it.isEncoder && it.isHardwareAccelerated && it.supportedTypes.any {t->t.equals("video/avc",true)}
        }?.name?:error("hardware_h264_unavailable")
        val selected=MediaCodec.createByCodecName(name)
        try {
            val format=MediaFormat.createVideoFormat("video/avc",640,360).apply{
                setByteBuffer("csd-0",ByteBuffer.wrap(byteArrayOf(0,0,0,1)+avc.sps))
                setByteBuffer("csd-1",ByteBuffer.wrap(byteArrayOf(0,0,0,1)+avc.pps))
            }
            selected.configure(format,target,null,0);selected.start();decoder=selected;true
        }catch(e:Exception){selected.release();throw e}
    }catch (_:Exception) {
        decoderProblem=true
        status("A câmera enviou H.264, mas o decodificador do PDV não aceitou o vídeo. Tente o perfil de baixa resolução.")
        false
    }
    private fun decode(sample:ByteArray) {
        val d=decoder?:return
        try{
            val input=d.dequeueInputBuffer(20_000)
            if(input>=0){
                val buffer=d.getInputBuffer(input)?:return
                if(buffer.capacity()<sample.size)return
                buffer.clear();buffer.put(sample)
                d.queueInputBuffer(input,0,sample.size,SystemClock.elapsedRealtimeNanos()/1000L,0)
            }
            val info=MediaCodec.BufferInfo()
            repeat(4){
                val output=d.dequeueOutputBuffer(info,0)
                when {
                    output>=0 -> d.releaseOutputBuffer(output,info.size>0)
                    output==MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                        val f=d.outputFormat
                        frameSurface?.updateVideoSize(f.getInteger(MediaFormat.KEY_WIDTH),f.getInteger(MediaFormat.KEY_HEIGHT),15)
                    }
                }
            }
        }catch (_:Exception) {
            decoderProblem=true
            status("A transmissão chegou, mas a reprodução não foi concluída. Confira se o vídeo é H.264.")
            releaseDecoder()
        }
    }
    private fun releaseDecoder() {
        val old=decoder;decoder=null
        runCatching{old?.stop()};runCatching{old?.release()}
    }
    fun close() {
        if(!closed.compareAndSet(false,true))return
        ui.removeCallbacksAndMessages(null)
        runCatching{publisher?.close()}
        runCatching{socket?.close()}
        // Socket closure interrupts the reader; release codec on the single worker.
        worker.shutdownNow()
        releaseDecoder()
        frameSurface?.release()
        frameSurface=null
        previewBitmap?.recycle()
        previewBitmap=null
        val shown=dialog;dialog=null;shown?.setOnDismissListener(null)
        if(shown?.isShowing==true)shown.dismiss()
    }
}
