package cam.monitoria.agent

import org.junit.Assert.*
import org.junit.Test

class RtmpAvcCopyPolicyTest {
    private fun nal(type:Int,vararg body:Int)=
        byteArrayOf(0,0,0,1,type.toByte())+body.map{it.toByte()}.toByteArray()

    @Test fun realIdrStartsMP4ButPFramesDoNot(){
        val idr=RtmpAvcCopyPolicy.inspect(nal(0x65,1,2,3))
        assertNotNull(idr)
        assertTrue(idr!!.keyframe)
        val delta=RtmpAvcCopyPolicy.inspect(nal(0x41,4,5))
        assertNotNull(delta)
        assertFalse(delta!!.keyframe)
        assertTrue(RtmpAvcCopyPolicy.canStart(idr.keyframe,1000))
        assertFalse(RtmpAvcCopyPolicy.canStart(delta.keyframe,1000))
        assertFalse(RtmpAvcCopyPolicy.boundary(true,2999))
        assertTrue(RtmpAvcCopyPolicy.boundary(true,3000))
        assertFalse(RtmpAvcCopyPolicy.boundary(false,5000))
    }

    @Test fun codecConfigurationIsTrackMetadataNotVideoSamples(){
        val sample=nal(7,9,8)+nal(8,7,6)+nal(9,0)+nal(0x65,11,12)
        val parsed=RtmpAvcCopyPolicy.inspect(sample)
        assertNotNull(parsed)
        assertArrayEquals(nal(0x65,11,12),parsed!!.bytes)
        assertTrue(parsed.keyframe)
        assertNull(RtmpAvcCopyPolicy.inspect(nal(7,9,8)+nal(8,7,6)))
    }

    @Test fun malformedPacketsCannotCreateVideos(){
        assertNull(RtmpAvcCopyPolicy.inspect(byteArrayOf()))
        assertNull(RtmpAvcCopyPolicy.inspect(byteArrayOf(0,0,1,0x65.toByte(),1,2)))
        assertNull(RtmpAvcCopyPolicy.inspect(nal(31,9,8)))
        assertNull(RtmpAvcCopyPolicy.inspect(nal(0x65)))
    }

    @Test fun keepSeiButRejectUnsupportedNals(){
        val sei=nal(6,42)+nal(0x41,7)
        val parsed=RtmpAvcCopyPolicy.inspect(sei)
        assertNotNull(parsed)
        assertArrayEquals(sei,parsed!!.bytes)
        assertFalse(parsed.keyframe)
        assertNull(RtmpAvcCopyPolicy.inspect(nal(13,1,2)+nal(0x65,3)))
    }
}
