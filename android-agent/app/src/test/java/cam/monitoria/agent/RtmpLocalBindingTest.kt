package cam.monitoria.agent

import org.junit.Assert.*
import org.junit.Test

class RtmpLocalBindingTest {
    private val url="rtmp://192.168.0.3:1935/live/0123456789ABCDEF0123456789abcdef"

    @Test fun parsedSourceMatchesLocalPublisherAndRetainsKey(){
        val binding=RtmpLocalBinding.parse(url,"192.168.0.8")
        assertEquals(url,binding.url)
        assertEquals("192.168.0.3",binding.receiverIp)
        assertEquals("192.168.0.8",binding.publisherIp)
        assertEquals(1935,binding.port)
    }
    @Test fun optionalSecondVideoPortRemainsBounded(){
        val binding=RtmpLocalBinding.parse(url.replace(":1935/",":1945/"),"192.168.0.2")
        assertEquals(1945,binding.port)
        assertEquals("192.168.0.2",binding.publisherIp)
    }
    @Test fun disallowInternetAndOtherPorts(){
        for (bad in listOf(
            url.replace("192.168.0.3","8.8.8.8"),
            url.replace(":1935",":443"),
            url.replace("rtmp://","rtmps://"),
            url+"?redirect=http://example.com",
            url.replace("/live/","/other/"),
            "rtmp://example.com:1935/live/0123456789ABCDEF0123456789abcdef"
        )) {
            assertThrows(Exception::class.java) {RtmpLocalBinding.parse(bad,"192.168.0.2")}
        }
    }
    @Test fun rejectMissingSecretAndUntrustedPublisher(){
        assertThrows(Exception::class.java){
            RtmpLocalBinding.parse("rtmp://192.168.0.3:1935/live/no","192.168.0.2")
        }
        assertThrows(Exception::class.java){RtmpLocalBinding.parse(url,"10.0.0.999")}
        assertThrows(Exception::class.java){RtmpLocalBinding.parse(url,"1.1.1.1")}
    }
    @Test fun videoGapDoesNotRestartListeningSocket(){
        assertEquals(RtmpReceiverCondition.AWAITING_CAMERA,
            RtmpReceiverRecovery.condition(false,false,false,60_000))
        assertEquals(RtmpReceiverCondition.CAMERA_CONNECTED_NO_FRAMES,
            RtmpReceiverRecovery.condition(false,true,true,120_000))
        assertEquals(RtmpReceiverCondition.FRAMES_RECENT,
            RtmpReceiverRecovery.condition(false,true,true,5_000))
        assertEquals(RtmpReceiverCondition.CAMERA_CONNECTED_NO_FRAMES,
            RtmpReceiverRecovery.condition(false,true,false,5_000))
    }

    @Test fun genuineReceiverFailureStillRequiresRecovery(){
        assertEquals(RtmpReceiverCondition.RECEIVER_FAILED,
            RtmpReceiverRecovery.condition(true,true,true,500))
        assertEquals(RtmpReceiverCondition.RECEIVER_FAILED,
            RtmpReceiverRecovery.condition(true,false,false,120_000))
    }

}
