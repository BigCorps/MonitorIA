package cam.monitoria.agent

import org.junit.Assert.*
import org.junit.Test

class ControlLoopProgressTest {
    @Test fun onlyOneRecoveryForStalledStage(){
        val progress=ControlLoopProgress()
        assertFalse(progress.requestRecovery(200_000L))
        progress.enter("config",1000L)
        assertFalse(progress.requestRecovery(90_999L))
        assertTrue(progress.requestRecovery(91_000L))
        assertFalse(progress.requestRecovery(200_000L))
        assertEquals(1,progress.recoveryAttempts)
        progress.enter("event_upload",200_000L)
        assertEquals(1000L,progress.ageMs(201_000L))
        assertTrue(progress.requestRecovery(290_000L))
        assertEquals(2,progress.recoveryAttempts)
        progress.enter("idle",300_000L)
        assertFalse(progress.requestRecovery(500_000L))
    }
    @Test fun transportCancellationDoesNotIncludeFiscalOrVideoWork(){
        val id="11111111-1111-4111-8111-111111111111"
        assertTrue(Backend.controlPath("/api/agent/android/config"))
        assertTrue(Backend.controlPath("/api/agent/heartbeat"))
        assertTrue(Backend.controlPath("/api/agent/android/cameras/$id/events"))
        assertTrue(Backend.controlPath("/api/agent/cameras/$id/status"))
        assertTrue(Backend.controlPath("/api/agent/cameras/$id/session"))
        assertFalse(Backend.controlPath("/api/agent/pdv/sale-clips/pending"))
        assertFalse(Backend.controlPath("/api/agent/pdv/sale-clips/$id/complete"))
        assertFalse(Backend.controlPath("/api/agent/clips/$id/complete"))
        assertFalse(Backend.controlPath("/api/agent/android/cameras/$id/pdv/sequences"))
    }
}
