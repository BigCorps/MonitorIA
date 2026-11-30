package cam.monitoria.agent

/** A failed link is not a crashed process. Keep one authenticated probe lane
 * alive, but stop camera/media work until two separate successful config +
 * heartbeat cycles. Every failure/network change fences in-flight responses.
 * All times are monotonic. No Android, socket or database access here. */
internal class PdvConnectivityGuard {
    enum class Phase { WAITING, VERIFYING, ONLINE }
    data class Snapshot(val phase:Phase,val generation:Long,val failures:Int,val nextProbeAt:Long)
    private var phase=Phase.WAITING
    private var generation=0L
    private var failures=0
    private var nextProbeAt=0L
    private var lastVerifiedAt=-1L
    @Synchronized fun snapshot()=Snapshot(phase,generation,failures,nextProbeAt)
    @Synchronized fun mediaAllowed()=phase==Phase.ONLINE
    @Synchronized fun canProbe(now:Long)=now>=nextProbeAt
    @Synchronized fun isCurrent(epoch:Long)=generation==epoch
    @Synchronized fun fail(epoch:Long,now:Long):Boolean {
        if(epoch!=generation)return false
        generation++
        phase=Phase.WAITING
        lastVerifiedAt=-1L
        failures=(failures+1).coerceAtMost(1000000)
        nextProbeAt=now+probeDelayMs(failures)
        return true
    }
    /** OS callbacks are hints, never proof of internet reachability.
     * Repeated link changes cannot bypass an existing probe cooldown. */
    @Synchronized fun networkChanged(now:Long) {
        generation++
        phase=Phase.WAITING
        lastVerifiedAt=-1L
        nextProbeAt=maxOf(nextProbeAt,now+5000L)
    }
    /** A late response from a canceled request cannot reopen capture. */
    @Synchronized fun acknowledge(epoch:Long,now:Long):Boolean {
        if(epoch!=generation)return false
        if(phase==Phase.ONLINE)return true
        if(lastVerifiedAt<0L){
            phase=Phase.VERIFYING;lastVerifiedAt=now;nextProbeAt=now+10000L
            return true
        }
        if(now-lastVerifiedAt<10000L)return true
        phase=Phase.ONLINE;failures=0;nextProbeAt=now;lastVerifiedAt=-1L
        return true
    }
    companion object {
        /** Only a task actively running can be stalled. Waiting for a camera
         * publisher or sleeping between WAN probes is healthy idle time. */
        fun workStalled(startedAt:Long,now:Long,timeoutMs:Long=25_000L):Boolean =
            startedAt>0L && now-startedAt>=timeoutMs

        fun probeDelayMs(failures:Int):Long=when(failures.coerceAtLeast(1)){
            1->20000L;2->40000L;3->60000L;4->120000L;else->300000L
        }
        fun sourceDelayMs(failures:Int):Long=when(failures.coerceAtLeast(1)){
            1->15000L;2->30000L;3->60000L;4->120000L;else->300000L
        }
    }
}
