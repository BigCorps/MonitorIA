package cam.monitoria.agent

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.FilterInputStream
import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import kotlin.math.min

/** Only the stage is exposed: never transmit credentials, RTMP stream names or raw errors. */
internal enum class RtmpProgress { TCP, HANDSHAKE, CONNECT, PUBLISH, AVC, FRAME, HEVC }

/** Strictly allowlisted explanations. Never surface Throwable.message or RTMP URLs. */
internal object RtmpFailureGuide {
    fun explain(phase:RtmpProgress, failure:Throwable):String = when {
        failure.message=="publish_key_invalid" ->
            "A câmera respondeu, mas a chave temporária da publicação não conferiu. Gere outro endereço e salve-o novamente na Intelbras."
        phase==RtmpProgress.TCP ->
            "A conexão TCP chegou ao PDV, mas a negociação RTMP não começou ou foi encerrada pela câmera."
        phase==RtmpProgress.HANDSHAKE ->
            "A negociação inicial RTMP passou, mas a câmera não completou o comando de conexão."
        phase==RtmpProgress.CONNECT ->
            "RTMP conectado, mas a publicação do vídeo não foi confirmada. Confira o destino personalizado e o endereço temporário completo."
        phase==RtmpProgress.PUBLISH ->
            "Publicação RTMP autorizada, mas o PDV não recebeu a configuração de vídeo H.264."
        phase==RtmpProgress.AVC ->
            "O PDV recebeu a configuração H.264, mas não recebeu quadros de vídeo válidos."
        phase==RtmpProgress.HEVC ->
            "A câmera anunciou vídeo H.265. Configure a transmissão em H.264, quando disponível."
        phase==RtmpProgress.FRAME ->
            "Quadros H.264 chegaram ao Android, mas ainda não foi confirmada uma imagem decodificada."
        else ->
            "Não foi possível concluir a recepção. Repita a sessão local com um novo endereço."
    }
}

/** Bounded RTMP/FLV AVC ingest for one operator-started, local-only test. */
internal data class AvcSequence(val sps:ByteArray,val pps:ByteArray,val nalLength:Int)
internal object FlvAvc {
    fun sequence(data:ByteArray):AvcSequence? = runCatching {
        require(data.size in 16..16384 && data[0].toInt() and 15==7 && data[1].toInt()==0)
        var p=5
        require(data[p++].toInt()==1)
        p+=3 // profile, compatibility and level
        val lengthSize=(data[p++].toInt() and 3)+1
        require(lengthSize in 1..4)
        val nsps=data[p++].toInt() and 31
        require(nsps in 1..4)
        fun block():ByteArray {
            require(p+2<=data.size)
            val len=((data[p++].toInt() and 255) shl 8) or (data[p++].toInt() and 255)
            require(len in 1..4096 && p+len<=data.size)
            return data.copyOfRange(p,p+len).also{p+=len}
        }
        val sps=block()
        repeat(nsps-1){block()}
        require(p<data.size)
        val npps=data[p++].toInt() and 255
        require(npps in 1..4)
        val pps=block()
        AvcSequence(sps,pps,lengthSize)
    }.getOrNull()
    fun frame(data:ByteArray,lengthSize:Int):ByteArray? = runCatching {
        require(data.size in 6..1_200_000 && (data[0].toInt() and 15)==7 && data[1].toInt()==1)
        require(lengthSize in 1..4)
        val result=ByteArrayOutputStream()
        var p=5
        var nals=0
        while(p<data.size) {
            require(++nals<=160 && p+lengthSize<=data.size)
            var length=0
            repeat(lengthSize){length=(length shl 8) or (data[p++].toInt() and 255)}
            require(length in 1..1_000_000 && p+length<=data.size)
            result.write(byteArrayOf(0,0,0,1))
            result.write(data,p,length)
            p+=length
        }
        require(nals>0)
        result.toByteArray()
    }.getOrNull()
}
internal class RtmpIngestProtocol(
    private val publishKey:String,
    private val onAvc:(AvcSequence)->Unit,
    private val onFrame:(ByteArray,Long)->Unit,
    private val onState:(String)->Unit={},
    private val onProgress:(RtmpProgress)->Unit={}
) {
    private data class Chunk(
        var len:Int=0,var type:Int=0,var stream:Int=0,var delta:Long=0,
        var timestamp:Long=0,var received:Int=0,var extended:Boolean=false,
        var initialized:Boolean=false,var data:ByteArrayOutputStream=ByteArrayOutputStream()
    )
    private val channels=mutableMapOf<Int,Chunk>()
    private var chunkSize=128
    private var accepted=false
    private var avc:AvcSequence?=null
    private var app="live"
    private var sentChunkSize=false
    private var pendingBytes=0
    private fun u8(input:InputStream):Int = input.read().also{require(it>=0){"stream_closed"}}
    private fun bytes(input:InputStream,n:Int):ByteArray {
        require(n in 0..1_200_000)
        val b=ByteArray(n);DataInputStream(input).readFully(b);return b
    }
    private fun u24(input:InputStream)=(u8(input) shl 16) or (u8(input) shl 8) or u8(input)
    private fun u32(input:InputStream):Long =
        ((u8(input).toLong() shl 24) or (u8(input).toLong() shl 16) or (u8(input).toLong() shl 8) or u8(input).toLong())
    private fun put24(v:Int)=byteArrayOf((v ushr 16).toByte(),(v ushr 8).toByte(),v.toByte())
    private fun put32(v:Int)=byteArrayOf((v ushr 24).toByte(),(v ushr 16).toByte(),(v ushr 8).toByte(),v.toByte())
    private fun write(out:OutputStream,type:Int,stream:Int,body:ByteArray) {
        require(body.size<=4096)
        val header=byteArrayOf(3,0,0,0)+put24(body.size)+byteArrayOf(type.toByte())+
            byteArrayOf(stream.toByte(),(stream ushr 8).toByte(),(stream ushr 16).toByte(),(stream ushr 24).toByte())
        out.write(header);out.write(body);out.flush()
    }
    private fun send(out:OutputStream,type:Int,body:ByteArray,stream:Int=0) {
        require(body.size<=4096)
        write(out,type,stream,body)
    }
    private fun number(v:Double)=byteArrayOf(0)+ByteBuffer.allocate(8).putDouble(v).array()
    private fun str(v:String):ByteArray {
        val b=v.toByteArray(StandardCharsets.UTF_8);require(b.size<=2048)
        return byteArrayOf(2,(b.size ushr 8).toByte(),b.size.toByte())+b
    }
    private fun prop(k:String,v:ByteArray):ByteArray {
        val b=k.toByteArray(StandardCharsets.US_ASCII);require(b.size<256)
        return byteArrayOf((b.size ushr 8).toByte(),b.size.toByte())+b+v
    }
    private fun obj(vararg pairs:Pair<String,ByteArray>):ByteArray {
        val out=ByteArrayOutputStream();out.write(3)
        for((k,v) in pairs)out.write(prop(k,v))
        out.write(byteArrayOf(0,0,9));return out.toByteArray()
    }
    private fun result(out:OutputStream,transaction:Double,reply:ByteArray,connection:Boolean=false) {
        val body=ByteArrayOutputStream()
        body.write(str("_result"));body.write(number(transaction))
        if(connection) {
            body.write(obj("fmsVer" to str("FMS/3,5,7,7009"),"capabilities" to number(31.0)))
        }else body.write(byteArrayOf(5))
        body.write(reply)
        send(out,20,body.toByteArray())
    }
    private fun status(out:OutputStream) {
        val body=str("onStatus")+number(0.0)+byteArrayOf(5)+obj(
            "level" to str("status"),"code" to str("NetStream.Publish.Start"),
            "description" to str("Publish accepted")
        )
        send(out,20,body,1)
    }
    private fun next(input:InputStream):Triple<Int,ByteArray,Long> {
        while(true) {
            val h=u8(input)
            val fmt=h ushr 6
            var csid=h and 63
            if(csid==0)csid=64+u8(input)
            else if(csid==1)csid=64+u8(input)+(u8(input) shl 8)
            require(csid in 2..100)
            val c=channels.getOrPut(csid){Chunk()}
            require(fmt==0 || c.initialized)
            require(fmt==3 || c.received==c.len)
            when(fmt) {
                0 -> {
                    val ts=u24(input);c.len=u24(input);c.type=u8(input)
                    c.stream=u8(input) or (u8(input) shl 8) or (u8(input) shl 16) or (u8(input) shl 24)
                    c.extended=ts==0xffffff;c.timestamp=if(c.extended)u32(input) else ts.toLong()
                    c.delta=0L;c.received=0;c.initialized=true
                }
                1 -> {
                    val d=u24(input);c.len=u24(input);c.type=u8(input)
                    c.extended=d==0xffffff;c.delta=if(c.extended)u32(input) else d.toLong()
                    c.timestamp+=c.delta;c.received=0
                }
                2 -> {
                    val d=u24(input);c.extended=d==0xffffff
                    c.delta=if(c.extended)u32(input) else d.toLong()
                    c.timestamp+=c.delta;c.received=0
                }
                3 -> {
                    require(c.len>0)
                    if(c.received==c.len){c.received=0;c.timestamp+=c.delta}
                    // Extended timestamp in fmt3 matches the preceding header.
                    // Do not reinterpret it as a fresh timestamp.
                    if(c.extended)u32(input)
                }
            }
            require(c.len in 0..1_200_000)
            val remaining=c.len-c.received
            require(remaining>=0)
            val count=min(remaining,chunkSize)
            require(pendingBytes+count<=4_000_000)
            if(count>0)c.data.write(bytes(input,count))
            c.received+=count
            pendingBytes+=count
            if(c.received==c.len){
                val completed=c.data.toByteArray()
                pendingBytes-=c.received
                c.data=ByteArrayOutputStream()
                return Triple(c.type,completed,c.timestamp)
            }
        }
    }
    private class Amf(val bytes:ByteArray){
        var p=0
        fun read(depth:Int=0):Any? {
            require(depth<=8)
            if(p>=bytes.size)return null
            val kind=bytes[p++].toInt() and 255
            fun count():Int {require(p+2<=bytes.size);val n=((bytes[p].toInt() and 255) shl 8) or (bytes[p+1].toInt() and 255);p+=2;return n}
            fun readString(n:Int):String{require(n in 0..8192&&p+n<=bytes.size);return String(bytes,p,n,StandardCharsets.UTF_8).also{p+=n}}
            return when(kind){
                0->{require(p+8<=bytes.size);ByteBuffer.wrap(bytes,p,8).double.also{p+=8}}
                1->{require(p<bytes.size);bytes[p++].toInt()!=0}
                2->readString(count())
                3,8,16->{
                    // AMF0 typed objects occur in some camera firmwares.
                    if(kind==8){require(p+4<=bytes.size);p+=4}
                    if(kind==16)readString(count())
                    val map=mutableMapOf<String,Any?>();var n=0
                    while(true){
                        val len=count()
                        if(len==0&&p<bytes.size&&(bytes[p].toInt() and 255)==9){p++;break}
                        require(++n<=48)
                        val key=readString(len)
                        map[key]=read(depth+1)
                    }
                    map
                }
                5,6->null
                10->{
                    require(p+4<=bytes.size)
                    val n=ByteBuffer.wrap(bytes,p,4).int;p+=4;require(n in 0..32)
                    List(n){read(depth+1)}
                }
                12->{require(p+4<=bytes.size);val n=ByteBuffer.wrap(bytes,p,4).int;p+=4;readString(n)}
                else->error("unsupported_amf")
            }
        }
    }
    private fun command(data:ByteArray,out:OutputStream) {
        val amf=Amf(data)
        val name=amf.read() as? String ?:return
        val txn=amf.read() as? Double ?:0.0
        val info=amf.read()
        when(name) {
            "connect"->{
                val application=(info as? Map<*,*>)?.get("app") as? String
                if(!application.isNullOrBlank())app=application.take(128)
                send(out,5,put32(2_500_000))
                send(out,6,put32(2_500_000)+byteArrayOf(2))
                send(out,1,put32(4096))
                sentChunkSize=true
                result(out,txn,obj("level" to str("status"),"code" to str("NetConnection.Connect.Success"),
                    "description" to str("Connection succeeded"),"objectEncoding" to number(0.0)),true)
                onProgress(RtmpProgress.CONNECT)
                onState("Conectada à rede. Aguardando autorização da publicação…")
            }
            "createStream"->{result(out,txn,number(1.0));send(out,4,byteArrayOf(0,0,0,0,0,1))}
            "publish"->{
                val supplied=(amf.read() as? String).orEmpty().substringBefore('?').trim('/').substringAfterLast('/')
                require(supplied.length in 24..128 && MessageDigest.isEqual(
                    supplied.toByteArray(StandardCharsets.US_ASCII),publishKey.toByteArray(StandardCharsets.US_ASCII)))
                    {"publish_key_invalid"}
                accepted=true
                onProgress(RtmpProgress.PUBLISH)
                status(out)
                onState("Publicação autenticada. Aguardando vídeo da câmera…")
            }
            "releaseStream","FCPublish","FCUnpublish","deleteStream"->Unit
        }
    }
    private fun playbackCommand(data:ByteArray,out:OutputStream,target:RtmpPlaybackTarget) {
        require(data.size<=32_768)
        val amf=Amf(data)
        val command=amf.read() as? String ?:return
        val transaction=amf.read() as? Double
        amf.read() // command object
        when {
            command=="_error" -> error("rtmp_playback_refused")
            command=="_result" && transaction==1.0 -> {
                val result=amf.read() as? Map<*,*>
                require(result?.get("code")=="NetConnection.Connect.Success")
                send(out,20,str("createStream")+number(2.0)+byteArrayOf(5))
            }
            command=="_result" && transaction==2.0 -> {
                val streamId=amf.read() as? Double ?:error("rtmp_invalid_stream")
                require(streamId in 1.0..Int.MAX_VALUE.toDouble() && streamId==streamId.toInt().toDouble())
                send(out,20,str("play")+number(0.0)+byteArrayOf(5)+str(target.stream)+number(-2.0),streamId.toInt())
                send(out,4,byteArrayOf(0,3)+put32(streamId.toInt())+put32(2000))
            }
            command=="onStatus" -> {
                val status=(amf.read() as? Map<*,*>)?.get("code")
                if(status=="NetStream.Play.Start")accepted=true
                require(status !in setOf("NetStream.Play.Failed","NetStream.Play.StreamNotFound","NetStream.Play.Stop"))
            }
        }
    }

    private class CountedInput(input:InputStream):FilterInputStream(input) {
        var count=0L; private set
        override fun read():Int=super.read().also{if(it>=0)count++}
        override fun read(b:ByteArray,offset:Int,length:Int):Int=super.read(b,offset,length).also{if(it>0)count+=it}
    }

    fun play(input:InputStream,output:OutputStream,target:RtmpPlaybackTarget) {
        val received=CountedInput(input)
        val c1=ByteArray(1536).also {
            java.security.SecureRandom().nextBytes(it)
            java.util.Arrays.fill(it,0,8,0.toByte())
        }
        output.write(3);output.write(c1);output.flush()
        require(u8(received)==3)
        val s1=bytes(received,1536)
        output.write(s1);output.flush()
        bytes(received,1536)
        onProgress(RtmpProgress.HANDSHAKE)
        send(output,1,put32(4096))
        send(output,20,str("connect")+number(1.0)+obj(
            "app" to str(target.application),"tcUrl" to str(target.connectionUrl),
            "flashVer" to str("LNX 9,0,124,2"),"videoCodecs" to number(128.0),
            "capabilities" to number(15.0),"objectEncoding" to number(0.0)))
        receiveMedia(received,output,target)
    }

    fun run(input:InputStream,output:OutputStream) {
        require(publishKey.matches(Regex("[A-Za-z0-9_-]{24,128}")))
        require(u8(input)==3) {"rtmp_version_unsupported"}
        val c1=bytes(input,1536)
        // RTMP simple handshake: S1 starts with timestamp (4 bytes) and zero
        // (4 bytes), followed by random bytes. Some embedded publishers reject
        // fully-random S1 headers despite accepting TCP and S0 version 3.
        val s1=ByteArray(1536).also{
            java.security.SecureRandom().nextBytes(it)
            java.util.Arrays.fill(it,0,8,0.toByte())
        }
        output.write(3);output.write(s1);output.write(c1);output.flush()
        bytes(input,1536) // C2
        onProgress(RtmpProgress.HANDSHAKE)
        onState("Conexão RTMP recebida. Autenticando transmissão…")
        receiveMedia(input,output,null)
    }

    private fun receiveMedia(input:InputStream,output:OutputStream,target:RtmpPlaybackTarget?) {
        var ackWindow=2_500_000
        var acknowledged=0L
        while(true) {
            val (type,data,time)=next(input)
            if(input is CountedInput && input.count-acknowledged>=ackWindow){
                acknowledged=input.count
                send(output,3,put32(acknowledged.toInt()))
            }
            when(type){
                1 -> if(data.size>=4)chunkSize=((data[0].toInt() and 127) shl 24) or
                    ((data[1].toInt() and 255) shl 16) or ((data[2].toInt() and 255) shl 8) or (data[3].toInt() and 255)
                4 -> if(data.size>=6 && data[0].toInt()==0 && data[1].toInt()==6)
                    send(output,4,byteArrayOf(0,7)+data.copyOfRange(2,6))
                5 -> if(target!=null && data.size==4)
                    ackWindow=ByteBuffer.wrap(data).int.coerceIn(65_536,16_000_000)
                9 -> {
                    require(accepted) {"publish_not_authorized"}
                    require(chunkSize in 1..65536)
                    if(data.size>1 && (data[0].toInt() and 15)==7){
                        if(data[1].toInt()==0) {
                            avc=FlvAvc.sequence(data)
                            avc?.let { onProgress(RtmpProgress.AVC); onAvc(it) }
                        } else if(data[1].toInt()==1) {
                            val config=avc?:continue
                            FlvAvc.frame(data,config.nalLength)?.let {sample->
                                onProgress(RtmpProgress.FRAME)
                                onFrame(sample,time)
                            }
                        }
                    }else if(data.isNotEmpty() && (data[0].toInt() and 15)==12){
                        onProgress(RtmpProgress.HEVC)
                        onState("A câmera envia H.265. Selecione H.264 para testar neste PDV.")
                    }
                }
                20,17 -> {
                    val body=if(type==20)data else if(data.firstOrNull()==0.toByte())data.copyOfRange(1,data.size) else continue
                    if(target==null)command(body,output) else playbackCommand(body,output,target)
                }
            }
            require(chunkSize in 1..65536)
        }
    }
}
