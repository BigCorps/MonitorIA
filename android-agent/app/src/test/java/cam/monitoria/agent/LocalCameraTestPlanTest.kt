package cam.monitoria.agent

import org.junit.Assert.*
import org.junit.Test
import java.net.URI

class LocalCameraTestPlanTest {
    private val signed = "rtsp://admin:PRIVATE_SAMPLE%40KEY@192.168.0.2:554/cam/realmonitor?channel=1&subtype=0"

    @Test fun singleTestDoesNotTryOtherProfiles() {
        val trials = LocalCameraTestPlan.trials(signed, false)
        assertEquals(1, trials.size)
        assertEquals(signed, trials.single().url)
        assertTrue(trials.single().tcpOnly)
    }

    @Test fun exhaustiveIsBoundedToSameCameraAndCredentials() {
        val trials = LocalCameraTestPlan.trials(signed, true)
        assertTrue(trials.size in 10..12)
        assertEquals(trials.size, trials.distinctBy { it.url to it.tcpOnly }.size)
        for (trial in trials) {
            val uri = URI(trial.url)
            assertEquals("rtsp", uri.scheme)
            assertEquals("192.168.0.2", uri.host)
            assertEquals(554, uri.port)
            assertEquals("admin:PRIVATE_SAMPLE%40KEY", uri.rawUserInfo)
            assertFalse(trial.label.contains("PRIVATE_SAMPLE"))
        }
        assertTrue(trials.any { it.url.endsWith("subtype=1") })
        assertTrue(trials.any { it.url.endsWith("/Streaming/Channels/102") })
        assertTrue(trials.any { !it.tcpOnly })
    }

    @Test fun cannotProbeInternetOrNonRtsp() {
        for (url in listOf(
            "rtsp://admin:secret@8.8.8.8:554/live",
            "https://192.168.0.2/video",
            "rtsp://camera.example.com/live",
            "rtsp://192.168.0.2/live#fragment"
        )) {
            assertThrows(IllegalArgumentException::class.java) {
                LocalCameraTestPlan.trials(url, true)
            }
        }
    }

    @Test fun missingPathAndNoCredentialsStillRemainOnOneHost() {
        val trials = LocalCameraTestPlan.trials("rtsp://192.168.0.8:8554", true)
        assertEquals("rtsp://192.168.0.8:8554/", trials.first().url)
        assertTrue(trials.all { URI(it.url).host == "192.168.0.8" && URI(it.url).port == 8554 })
    }
    @Test fun credentialsAreEscapedAndStayOnChosenCamera() {
        val url = LocalCameraTestPlan.withCredentials(
            "rtsp://192.168.0.2:554/cam/realmonitor?channel=1&subtype=1",
            "admin", "A@b: 7%")
        val parsed = URI(url)
        assertEquals("192.168.0.2", parsed.host)
        assertEquals(554, parsed.port)
        assertEquals("admin:A%40b%3A%207%25", parsed.rawUserInfo)
        assertEquals("/cam/realmonitor", parsed.path)
        assertEquals("channel=1&subtype=1", parsed.rawQuery)
        assertEquals(url, LocalCameraTestPlan.withCredentials(url, "", ""))
    }

    @Test fun partialCredentialsAreRejected() {
        assertThrows(IllegalArgumentException::class.java) {
            LocalCameraTestPlan.withCredentials("rtsp://192.168.0.2:554/", "admin", "")
        }
        assertThrows(IllegalArgumentException::class.java) {
            LocalCameraTestPlan.withCredentials("rtsp://192.168.0.2:554/", "", "secret")
        }
    }


}
