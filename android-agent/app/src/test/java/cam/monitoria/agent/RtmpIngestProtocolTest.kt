package cam.monitoria.agent

import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.ByteArrayInputStream
import java.nio.ByteBuffer

class RtmpIngestProtocolTest {
    private val token="0123456789abcdef0123456789abcdef"
    private val sps=byteArrayOf(0x67,0x42,0x00,0x1e,0x95.toByte())
    private val pps=byteArrayOf(0x68,0xce.toByte(),0x06)
    private fun seq()=byteArrayOf(0x17,0,0,0,0,1,0x42,0,0x1e,0xff.toByte(),0xe1.toByte(),0,5)+sps+
        byteArrayOf(1,0,3)+pps
    private fun sample()=byteArrayOf(0x17,1,0,0,0,0,0,0,3,0x65,0x12,0x34)
    @Test fun flvConfigurationIsParsedWithoutNativeDependencies(){
        val config=FlvAvc.sequence(seq())!!
        assertArrayEquals(sps,config.sps)
        assertArrayEquals(pps,config.pps)
        assertEquals(4,config.nalLength)
    }
    @Test fun avcFrameBecomesAnnexBForHardwareCodec(){
        val data=FlvAvc.frame(sample(),4)!!
        assertArrayEquals(byteArrayOf(0,0,0,1,0x65,0x12,0x34),data)
        assertNull(FlvAvc.frame(byteArrayOf(0x17,1,0,0,0,0x7f),4))
        assertNull(FlvAvc.frame(byteArrayOf(0x17,0,0,0,0),4))
    }
    private fun str(v:String):ByteArray{
        val b=v.toByteArray()
        return byteArrayOf(2,(b.size ushr 8).toByte(),b.size.toByte())+b
    }
    private fun num(n:Double)=byteArrayOf(0)+ByteBuffer.allocate(8).putDouble(n).array()
    private fun obj():ByteArray {
        val b="app".toByteArray()
        return byteArrayOf(3,0,b.size.toByte())+b+str("live")+byteArrayOf(0,0,9)
    }
    private fun cmd(name:String,n:Double,extra:ByteArray)=str(name)+num(n)+extra
    private fun rtmpPacket(type:Int,content:ByteArray):ByteArray {
        require(content.size<=128)
        return byteArrayOf(3,0,0,0,0,0,content.size.toByte(),type.toByte(),0,0,0,0)+content
    }
    private fun payload(supplied:String):ByteArray {
        val out=ByteArrayOutputStream()
        out.write(3)
        out.write(ByteArray(1536))
        out.write(ByteArray(1536))
        out.write(rtmpPacket(20,cmd("connect",1.0,obj())))
        out.write(rtmpPacket(20,cmd("createStream",2.0,byteArrayOf(5))))
        out.write(rtmpPacket(20,cmd("publish",0.0,byteArrayOf(5)+str(supplied)+str("live"))))
        out.write(rtmpPacket(9,seq()))
        out.write(rtmpPacket(9,sample()))
        return out.toByteArray()
    }
    @Test fun syntheticCameraPublishesOnlyWithItsEphemeralSecret(){
        var frames=0
        var configs=0
        val output=ByteArrayOutputStream()
        runCatching{
            RtmpIngestProtocol(token,{configs++},{bytes,_->assertArrayEquals(FlvAvc.frame(sample(),4),bytes);frames++})
                .run(ByteArrayInputStream(payload(token)),output)
        }
        assertEquals(1,configs)
        assertEquals(1,frames)
        assertTrue(output.toByteArray().size>3100)
        assertTrue(String(output.toByteArray(),Charsets.ISO_8859_1).contains("NetStream.Publish.Start"))
    }
    @Test fun wrongPublishKeyNeverAcceptsVideo(){
        var frames=0
        var configs=0
        val result=runCatching {
            RtmpIngestProtocol(token,{configs++},{_,_->frames++})
                .run(ByteArrayInputStream(payload("different-token-0123456789abcdef")),ByteArrayOutputStream())
        }
        assertTrue(result.isFailure)
        assertEquals(0,frames)
        assertEquals(0,configs)
    }
    @Test fun incompatibleH265PacketsAreRejectedWithoutDecoding(){
        val h265=ByteArray(24).apply { this[0]=0x1c.toByte();this[1]=0 }
        assertNull(FlvAvc.sequence(h265))
        val payload=byteArrayOf(0x1c,1,0,0,0,0,0,0,3,0x65,0x12,0x34)
        assertNull(FlvAvc.frame(payload,4))
    }

    @Test fun handshakeAndPublishEmitPhasesWithoutSecrets(){
        val phases=mutableListOf<RtmpProgress>()
        val output=ByteArrayOutputStream()
        runCatching {
            RtmpIngestProtocol(token,{}, {_,_->},onProgress={phases.add(it)})
                .run(ByteArrayInputStream(payload(token)),output)
        }
        assertEquals(listOf(RtmpProgress.HANDSHAKE,RtmpProgress.CONNECT,RtmpProgress.PUBLISH,
            RtmpProgress.AVC,RtmpProgress.FRAME),phases)
        val handshake=output.toByteArray()
        assertEquals(3,handshake[0].toInt())
        assertArrayEquals(ByteArray(8),handshake.copyOfRange(1,9))
    }

    @Test fun failureGuidanceDistinguishesStagesWithoutExposingRawErrors(){
        assertTrue(RtmpFailureGuide.explain(RtmpProgress.TCP,RuntimeException("rtmp://secret"))
            .contains("negociação RTMP"))
        assertTrue(RtmpFailureGuide.explain(RtmpProgress.CONNECT,RuntimeException("raw-password"))
            .contains("publicação"))
        assertTrue(RtmpFailureGuide.explain(RtmpProgress.PUBLISH,RuntimeException("secret"))
            .contains("configuração"))
        val failed=RtmpFailureGuide.explain(RtmpProgress.CONNECT,
            IllegalArgumentException("publish_key_invalid"))
        assertTrue(failed.contains("chave temporária"))
        assertFalse(failed.contains(token))
        assertFalse(failed.contains("raw-password"))
    }

}
