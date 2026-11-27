package cam.monitoria.agent

/** Stage-local monotonic watchdog. Do not start a second control worker:
 * cancellation merely asks the existing HTTP call to return. */
internal class ControlLoopProgress {
    private data class Stage(val name:String,val started:Long,val cancelled:Boolean=false)
    @Volatile private var stage=Stage("idle",-1L)
    @Volatile var recoveryAttempts=0
        private set
    @Synchronized fun enter(name:String,now:Long){stage=Stage(name,now)}
    fun name():String=stage.name
    fun ageMs(now:Long):Long {
        val s=stage
        return if(s.started<0L)0L else (now-s.started).coerceAtLeast(0L)
    }
    @Synchronized fun requestRecovery(now:Long):Boolean{
        val s=stage
        if(s.name=="idle"||s.started<0L||s.cancelled||now-s.started<90_000L)return false
        stage=s.copy(cancelled=true)
        recoveryAttempts++
        return true
    }
}
