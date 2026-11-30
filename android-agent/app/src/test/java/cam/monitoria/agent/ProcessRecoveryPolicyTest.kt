package cam.monitoria.agent

import org.junit.Assert.*
import org.junit.Test

class ProcessRecoveryPolicyTest {
    private fun allowed(enabled:Boolean=true,armed:Boolean=true,requested:Boolean=true,
                        approved:String="0.2.22-private",current:String="0.2.22-private",
                        paired:Boolean=true,source:Boolean=true)=
        ProcessRecoveryPolicy.allowed(enabled,armed,requested,approved,current,paired,source)

    @Test fun recoveryRequiresCurrentExplicitConsentAndPriorRunningPairing() {
        assertTrue(allowed())
        assertFalse(allowed(enabled=false))
        assertFalse(allowed(armed=false))
        assertFalse(allowed(requested=false))
        assertFalse(allowed(approved=""))
        assertFalse(allowed(current="0.2.23-private"))
        assertFalse(allowed(paired=false))
        assertFalse(allowed(source=false))
    }

    @Test fun pdvRecoveryNeverExhaustsAndDelayIsBounded(){
        var a=ProcessRecoveryPolicy.nextContinuousAttempt(1000L,-1L,0)!!
        repeat(100) { a=ProcessRecoveryPolicy.nextContinuousAttempt(a.windowStartedAt+1000L,a.windowStartedAt,a.count)!! }
        assertEquals(101,a.count)
        assertEquals(300_000L,ProcessRecoveryPolicy.retryDelayMs(a.count))
        assertEquals(1,ProcessRecoveryPolicy.nextContinuousAttempt(a.windowStartedAt+ProcessRecoveryPolicy.WINDOW_MS,a.windowStartedAt,a.count)!!.count)
        assertEquals(0L,ProcessRecoveryPolicy.retryDelayMs(1))
        assertEquals(10_000L,ProcessRecoveryPolicy.retryDelayMs(2))
    }
    @Test fun crashLoopIsBoundedAndWindowExpires() {
        val a=ProcessRecoveryPolicy.nextAttempt(1000L,-1L,0)!!
        val b=ProcessRecoveryPolicy.nextAttempt(2000L,a.windowStartedAt,a.count)!!
        val c=ProcessRecoveryPolicy.nextAttempt(3000L,b.windowStartedAt,b.count)!!
        assertEquals(1,a.count)
        assertEquals(2,b.count)
        assertEquals(3,c.count)
        assertNull(ProcessRecoveryPolicy.nextAttempt(4000L,c.windowStartedAt,c.count))
        val after=ProcessRecoveryPolicy.nextAttempt(1000L+ProcessRecoveryPolicy.WINDOW_MS,c.windowStartedAt,c.count)!!
        assertEquals(1,after.count)
        assertEquals(1,ProcessRecoveryPolicy.nextAttempt(500L,c.windowStartedAt,c.count)!!.count)
        assertNull(ProcessRecoveryPolicy.nextAttempt(-1L,c.windowStartedAt,c.count))
    }
    @Test fun previouslyArmedPdvApprovalsSurviveOnlyTheDirectCode25Upgrade(){
        val previous="0.2.23-private"
        val current="0.2.24-private"
        assertTrue(ProcessRecoveryPolicy.allowed(true,true,true,previous,current,true,true))
        assertFalse(ProcessRecoveryPolicy.allowed(true,false,true,previous,current,true,true))
        assertFalse(ProcessRecoveryPolicy.allowed(true,true,true,previous,current,false,true))
        assertTrue(FiscalMediaWorkPolicy.mayResumeAfterBoot(true,true,previous,current))
        assertFalse(FiscalMediaWorkPolicy.mayResumeAfterBoot(true,false,previous,current))
        assertFalse(PdvUpgradeConsent.matches("0.2.22-private",current))
        assertFalse(PdvUpgradeConsent.matches(previous,"0.3.1"))
        assertFalse(PdvUpgradeConsent.matches(current,"0.2.25-private"))
    }
}
