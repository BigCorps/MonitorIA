package cam.monitoria.agent

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CaptureStabilityTest {
    private fun config()=JSONObject().put("id","local-camera")
        .put("status","offline")
        .put("monitoringAllowed",true)
        .put("monitoringEnabled",true)
        .put("activeProfileVersion",3)
        .put("captureSessionId","synthetic-session")
        .put("pdvTemporal",JSONObject().put("expiresAt","2026-11-20T14:00:00Z")
            .put("leaseDeadlineMonotonicMs",12345L)
            .put("zoneId","approved-zone"))

    @Test fun onlineOfflineStatusAndLeaseRefreshDoNotRestartCamera(){
        val a=config()
        val first=CameraConfigFingerprint.from(a,"rtmp://192.168.0.3:1935/live/AAA","192.168.0.8")
        a.put("status","online")
        a.getJSONObject("pdvTemporal").put("expiresAt","2026-11-20T14:01:00Z")
            .put("leaseDeadlineMonotonicMs",99999L)
        val second=CameraConfigFingerprint.from(a,"rtmp://192.168.0.3:1935/live/AAA","192.168.0.8")
        assertEquals(first,second)
    }

    @Test fun actualAuthorizationOrSourceChangesStillRequireReconfiguration(){
        val base=config()
        val first=CameraConfigFingerprint.from(base,"rtmp://192.168.0.3:1935/live/AAA","192.168.0.8")
        assertNotEquals(first,CameraConfigFingerprint.from(
            JSONObject(base.toString()).put("monitoringAllowed",false),
            "rtmp://192.168.0.3:1935/live/AAA","192.168.0.8"))
        assertNotEquals(first,CameraConfigFingerprint.from(
            JSONObject(base.toString()).put("activeProfileVersion",4),
            "rtmp://192.168.0.3:1935/live/AAA","192.168.0.8"))
        assertNotEquals(first,CameraConfigFingerprint.from(base,
            "rtmp://192.168.0.3:1935/live/BBB","192.168.0.8"))
        assertNotEquals(first,CameraConfigFingerprint.from(base,
            "rtmp://192.168.0.3:1935/live/AAA","192.168.0.2"))
    }

    @Test fun singleCpuSpikeDoesNotPauseButSustainedCpuDoes(){
        assertFalse(CapturePausePolicy.shouldPause(null,0))
        assertFalse(CapturePausePolicy.shouldPause("cpu",1))
        assertFalse(CapturePausePolicy.shouldPause("cpu",2))
        assertTrue(CapturePausePolicy.shouldPause("cpu",3))
        assertTrue(CapturePausePolicy.shouldPause("cpu",15))
    }

    @Test fun criticalProtectionIsAlwaysImmediate(){
        for(reason in listOf("disk","ram","process_memory","thermal","queue")){
            assertTrue(reason,CapturePausePolicy.shouldPause(reason,0))
        }
        val gb=1024L*1024*1024
        assertEquals("cpu",ResourceBudget.pauseReason(10*gb,250L*1024*1024,0,95.0,0,4*gb,2*gb))
        assertEquals("thermal",ResourceBudget.pauseReason(10*gb,250L*1024*1024,3,0.0,0,4*gb,2*gb))
        assertEquals("disk",ResourceBudget.pauseReason(0,250L*1024*1024,0,0.0,0,4*gb,2*gb))
        assertNull(ResourceBudget.pauseReason(10*gb,250L*1024*1024,0,70.0,0,4*gb,2*gb))
    }
}
