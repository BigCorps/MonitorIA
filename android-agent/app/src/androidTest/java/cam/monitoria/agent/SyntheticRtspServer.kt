package cam.monitoria.agent

import java.io.BufferedInputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.ByteBuffer
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

/** Deliberately small, loopback-only H264 RTP-over-RTSP simulator. No production credentials or camera access. */
class SyntheticRtspServer(bytes:ByteArray):AutoCloseable {
    private val server=ServerSocket(0,4,InetAddress.getByName("127.0.0.1"))
    private val sockets=CopyOnWriteArrayList<Socket>()
    @Volatile var paused=false
    @Volatile private var closed=false
    private val nals:List<ByteArray>
    val url="rtsp://127.0.0.1:${server.localPort}/camera"
    init {
        val starts=mutableListOf<Pair<Int,Int>>()
        var i=0
        while(i<bytes.size-3){val len=if(bytes[i]==0.toByte()&&bytes[i+1]==0.toByte()&&bytes[i+2]==0.toByte()&&bytes[i+3]==1.toByte())4 else if(bytes[i]==0.toByte()&&bytes[i+1]==0.toByte()&&bytes[i+2]==1.toByte())3 else 0
            if(len>0){starts.add(i to len);i+=len}else i++}
        nals=starts.mapIndexed {index,pair->bytes.copyOfRange(pair.first+pair.second,if(index+1<starts.size)starts[index+1].first else bytes.size)}
        thread(isDaemon=true,name="synthetic-rtsp-accept"){while(!closed)try{val socket=server.accept();sockets.add(socket);thread(isDaemon=true){serve(socket)}}catch(_:Exception){}}
    }
    private fun serve(socket:Socket){
        try {
            val input=BufferedInputStream(socket.getInputStream());val output=socket.getOutputStream()
            fun line():String {val b=StringBuilder();while(true){val c=input.read();if(c<0)error("closed");if(c==10)break;if(c!=13)b.append(c.toChar());check(b.length<8192)};return b.toString()}
            while(!closed&&!socket.isClosed){
                val request=line();if(request.isBlank())continue
                val headers=mutableMapOf<String,String>();while(true){val h=line();if(h.isBlank())break;val pair=h.split(":",limit=2);headers[pair[0].lowercase()]=pair.getOrElse(1){""}.trim()}
                val method=request.substringBefore(' ');var extra="";var body=""
                when(method){
                    "OPTIONS"->extra="Public: OPTIONS, DESCRIBE, SETUP, PLAY, GET_PARAMETER, TEARDOWN\r\n"
                    "DESCRIBE"->{
                        val sps=Base64.getEncoder().encodeToString(nals.first {it[0].toInt() and 31==7});val pps=Base64.getEncoder().encodeToString(nals.first {it[0].toInt() and 31==8})
                        body="v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=synthetic\r\nc=IN IP4 127.0.0.1\r\nt=0 0\r\na=control:*\r\nm=video 0 RTP/AVP 96\r\na=rtpmap:96 H264/90000\r\na=fmtp:96 packetization-mode=1;sprop-parameter-sets=$sps,$pps\r\na=control:trackID=0\r\n"
                        extra="Content-Type: application/sdp\r\nContent-Base: $url/\r\n"
                    }
                    "SETUP"->extra="Transport: RTP/AVP/TCP;unicast;interleaved=0-1\r\nSession: synthetic;timeout=60\r\n"
                    "PLAY"->extra="Session: synthetic\r\nRange: npt=0.000-\r\nRTP-Info: url=$url/trackID=0;seq=1;rtptime=0\r\n"
                    else->extra="Session: synthetic\r\n"
                }
                synchronized(output){output.write(("RTSP/1.0 200 OK\r\nCSeq: ${headers["cseq"]}\r\n"+extra+"Content-Length: ${body.toByteArray().size}\r\n\r\n"+body).toByteArray());output.flush()}
                if(method=="PLAY")thread(isDaemon=true,name="synthetic-rtp"){stream(socket,output)}
                if(method=="TEARDOWN")break
            }
        }catch(_:Exception){}finally{runCatching {socket.close()}}
    }
    private fun stream(socket:Socket,output:OutputStream){
        var seq=1;var timestamp=0
        fun packet(payload:ByteArray,marker:Boolean){val rtp=ByteBuffer.allocate(12+payload.size).put(0x80.toByte()).put((96 or if(marker)128 else 0).toByte()).putShort((seq++).toShort()).putInt(timestamp).putInt(12345).put(payload).array();synchronized(output){output.write(byteArrayOf(36,0,(rtp.size shr 8).toByte(),rtp.size.toByte()));output.write(rtp);output.flush()}}
        try {while(!closed&&!socket.isClosed)for(nal in nals){
            while(paused&&!closed)Thread.sleep(20)
            if(closed)return
            val type=nal[0].toInt() and 31;if(type !in listOf(1,5,7,8))continue
            if(nal.size<=1000)packet(nal,type==1||type==5) else {var offset=1;while(offset<nal.size){val count=minOf(998,nal.size-offset);val end=offset+count==nal.size;val fu=byteArrayOf(((nal[0].toInt() and 0xe0) or 28).toByte(),(type or (if(offset==1)128 else 0) or (if(end)64 else 0)).toByte())+nal.copyOfRange(offset,offset+count);packet(fu,end&&(type==1||type==5));offset+=count}}
            if(type==1||type==5){timestamp+=18000;Thread.sleep(200)}
        }}catch(_:Exception){}
    }
    override fun close(){closed=true;runCatching {server.close()};sockets.forEach {runCatching {it.close()}}}
}
