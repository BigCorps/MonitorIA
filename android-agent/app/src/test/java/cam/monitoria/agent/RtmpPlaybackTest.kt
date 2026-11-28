package cam.monitoria.agent

import org.junit.Assert.*
import org.junit.Assume.assumeNotNull
import org.junit.Test

class RtmpPlaybackTest {
    @Test fun playbackRoutesAreExplicitAndCredentialSafe() {
        val local=RtmpPlaybackTarget.parse("rtmp://192.168.1.20:1935/live/camera?token=synthetic")!!
        assertEquals("live",local.application)
        assertEquals("camera?token=synthetic",local.stream)
        assertEquals("rtmp://192.168.1.20:1935/live",local.connectionUrl)
        assertNotNull(RtmpPlaybackTarget.parse("rtmps://camera.example.test:1936/live/feed"))
        assertNull(RtmpPlaybackTarget.parse("rtmp://camera.example.test/live/feed"))
        assertNull(RtmpPlaybackTarget.parse("rtmps://192.168.1.20/live/feed"))
        assertNull(RtmpPlaybackTarget.parse("rtmps://user:secret@camera.example.test/live/feed"))
        assertNull(RtmpPlaybackTarget.parse("rtmps://camera.example.test/live"))
        assertNull(RtmpPlaybackTarget.parse("rtmps://camera.example.test/live/../feed"))
    }

    @Test fun liveFixtureDeliversAvcOverPlaybackProtocol() {
        verifyFixture("MONITORIA_SYNTHETIC_RTMP_PULL")
    }

    @Test fun tlsFixtureDeliversAvcWithMatchingCertificate() {
        verifyFixture("MONITORIA_SYNTHETIC_RTMPS_PULL")
    }

    @Test fun tlsFixtureRejectsWrongHostname() {
        val address=System.getenv("MONITORIA_SYNTHETIC_RTMPS_WRONG_HOST")
        assumeNotNull(address)
        val target=checkNotNull(RtmpPlaybackTarget.parse(checkNotNull(address)))
        assertThrows(javax.net.ssl.SSLHandshakeException::class.java) { target.open {}.close() }
    }

    private fun verifyFixture(variable:String) {
        val address=System.getenv(variable)
        assumeNotNull(address)
        val target=checkNotNull(RtmpPlaybackTarget.parse(checkNotNull(address)))
        var config=false
        var frames=0
        target.open {}.use { socket ->
            val result=runCatching {
                RtmpIngestProtocol("",onAvc={ config=true },onFrame={ frame,_ ->
                    assertTrue(config)
                    assertTrue(frame.size>4)
                    if(++frames==8)socket.close()
                }).play(socket.getInputStream(),socket.getOutputStream(),target)
            }
            if(frames<8) result.getOrThrow()
        }
        assertEquals(8,frames)
    }
}
