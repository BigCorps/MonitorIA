package cam.monitoria.agent
import org.junit.Assert.*
import org.junit.Test
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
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
    @Test fun fiveThirtyAndOneHundredTwentyMinuteWanOutagesKeepMediaInSafeRest(){
        for(minutes in listOf(5,30,120)){
            val g=PdvConnectivityGuard()
            g.acknowledge(0,1_000);g.acknowledge(0,11_000)
            assertTrue(g.mediaAllowed())
            var now=20_000L
            val restoredAt=now+minutes*60_000L
            var probes=0
            while(now<restoredAt){
                assertTrue(g.fail(g.snapshot().generation,now))
                assertFalse(g.mediaAllowed()) // LAN may still be healthy.
                val due=g.snapshot().nextProbeAt
                assertFalse(g.canProbe(due-1))
                now=due
                probes++
            }
            assertTrue(probes<=minutes/5+6)
            val generation=g.snapshot().generation
            assertTrue(g.acknowledge(generation,now));assertFalse(g.mediaAllowed())
            assertTrue(g.acknowledge(generation,now+10_000));assertTrue(g.mediaAllowed())
        }
    }

    @Test fun repeatedFlapsCanNeverReopenFromStaleAuthenticatedReplies(){
        val g=PdvConnectivityGuard()
        var now=1_000L
        repeat(100){
            val generation=g.snapshot().generation
            assertTrue(g.acknowledge(generation,now))
            g.networkChanged(now+1_000)
            assertFalse(g.acknowledge(generation,now+10_000))
            assertFalse(g.mediaAllowed())
            now+=10_001
        }
        val generation=g.snapshot().generation
        assertTrue(g.acknowledge(generation,now))
        assertFalse(g.mediaAllowed())
        assertTrue(g.acknowledge(generation,now+10_000))
        assertTrue(g.mediaAllowed())
    }

    @Test fun sourceAbsenceOrWanRestAloneNeverLooksLikeNativeWorkStalled(){
        val now=120*60_000L
        assertFalse(PdvConnectivityGuard.workStalled(0,now))
        assertFalse(PdvConnectivityGuard.workStalled(now-24_999,now))
        assertTrue(PdvConnectivityGuard.workStalled(now-25_000,now))
        assertTrue(PdvConnectivityGuard.workStalled(now-12_000,now,12_000L))
        assertFalse(PdvConnectivityGuard.workStalled(0,now,12_000L))
    }
    @Test fun cancelClosesAnActualCallAndAnOldGenerationCannotStartAnother(){
        if(!BuildConfig.PDV_CHANNEL)return
        val g=PdvConnectivityGuard()
        val executor=Executors.newSingleThreadExecutor()
        ServerSocket(0,1,InetAddress.getByName("127.0.0.1")).use {server->
            val accepted=CountDownLatch(1)
            val finish=CountDownLatch(1)
            val listener=Thread {
                server.accept().use {
                    accepted.countDown()
                    finish.await(5,TimeUnit.SECONDS)
                }
            }.apply {isDaemon=true;start()}
            try {
                val client=OkHttpClient.Builder().callTimeout(10,TimeUnit.SECONDS).build()
                val request=Request.Builder().url("http://127.0.0.1:${server.localPort}/").build()
                val call=client.newCall(request)
                val result=executor.submit<Boolean> {
                    Backend.withPdvPermit({g.isCurrent(0)}) {
                        runCatching {Backend.execute(call){it.code}}.exceptionOrNull() is IOException
                    }
                }
                assertTrue("loopback call reached transport",accepted.await(3,TimeUnit.SECONDS))
                assertTrue(g.fail(0,1_000))
                Backend.cancelPdvNetworkPending()
                assertTrue("cancellation completed before the HTTP deadline",result.get(3,TimeUnit.SECONDS))
                assertTrue(call.isCanceled())
                val late=client.newCall(request)
                val failure=Backend.withPdvPermit({g.isCurrent(0)}) {
                    runCatching {Backend.execute(late){it.code}}.exceptionOrNull()
                }
                assertTrue(failure is IOException)
                assertFalse("old generation was fenced before execute",late.isExecuted())
            }finally{
                finish.countDown()
                executor.shutdownNow()
                server.close()
                listener.join(2_000)
            }
        }
    }
}
