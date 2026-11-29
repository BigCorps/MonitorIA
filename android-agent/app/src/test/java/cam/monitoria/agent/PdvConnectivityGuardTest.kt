package cam.monitoria.agent
import org.junit.Assert.*
import org.junit.Test
class PdvConnectivityGuardTest {
    @Test fun firstAckDoesNotResumeCapture(){
        val g=PdvConnectivityGuard()
        assertTrue(g.canProbe(0));assertFalse(g.mediaAllowed())
        assertTrue(g.acknowledge(0,1000));assertFalse(g.mediaAllowed())
        assertFalse(g.canProbe(10999));assertTrue(g.canProbe(11000))
        assertTrue(g.acknowledge(0,11000));assertTrue(g.mediaAllowed())
    }
    @Test fun lateSuccessCannotReopenAfterLoss(){
        val g=PdvConnectivityGuard();g.acknowledge(0,1000);g.acknowledge(0,11000)
        assertTrue(g.fail(0,20000));assertFalse(g.mediaAllowed())
        assertFalse(g.acknowledge(0,21000));assertFalse(g.fail(0,21000))
        assertFalse(g.canProbe(39999));assertTrue(g.canProbe(40000))
    }
    @Test fun repeatedNetworkHintsCannotBypassCooldown(){
        val g=PdvConnectivityGuard();assertTrue(g.fail(0,1000))
        g.networkChanged(2000);g.networkChanged(3000)
        assertFalse(g.canProbe(20999));assertTrue(g.canProbe(21000))
        val epoch=g.snapshot().generation
        g.acknowledge(epoch,21000);assertFalse(g.mediaAllowed())
        g.networkChanged(22000);assertFalse(g.acknowledge(epoch,31000))
    }
    @Test fun outageIsBoundedAndNeverTerminal(){
        val g=PdvConnectivityGuard();var now=0L
        repeat(10000){
            val e=g.snapshot().generation
            assertTrue(g.fail(e,now));assertFalse(g.mediaAllowed())
            val due=g.snapshot().nextProbeAt
            assertTrue(due-now in 20000L..300000L)
            assertFalse(g.canProbe(due-1));now=due;assertTrue(g.canProbe(now))
        }
        val e=g.snapshot().generation
        assertTrue(g.acknowledge(e,now));assertTrue(g.acknowledge(e,now+10000))
        assertTrue(g.mediaAllowed());assertEquals(0,g.snapshot().failures)
    }
    @Test fun missingCameraBackoffIsBounded(){
        assertEquals(listOf(15000L,30000L,60000L,120000L,300000L,300000L),
            (1..6).map {PdvConnectivityGuard.sourceDelayMs(it)})
    }
}
