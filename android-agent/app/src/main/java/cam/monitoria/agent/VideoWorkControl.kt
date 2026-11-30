package cam.monitoria.agent

import java.util.concurrent.locks.ReentrantLock
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionException
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

internal class VideoWorkPaused : RuntimeException()

internal class VideoWorkProgress {
    private data class Stage(val name:String,val startedAtMs:Long)
    @Volatile private var stage=Stage("not_started",0L)

    fun update(name:String,nowMs:Long) { stage=Stage(name,nowMs) }
    fun name():String=stage.name
    fun ageMs(nowMs:Long):Long {
        val startedAt=stage.startedAtMs
        return if(startedAt>0L)(nowMs-startedAt).coerceAtLeast(0L) else 0L
    }
    fun stalled(nowMs:Long):Boolean=ageMs(nowMs)>150_000L
}

// Native media calls can outlive stopService. A replacement service must
// neither start another decoder nor prune files that the previous one uses.
internal object LocalVideoWork {
    private val lock=ReentrantLock()

    fun <T> tryRun(work:()->T):T? {
        if(!lock.tryLock())return null
        try {return work()} finally {lock.unlock()}
    }
}

/**
 * Native decoding may return late or hang. Start the essential ACK on a
 * separate thread by the deadline; keep the files until the decoder returns.
 */
internal class FiscalAckDeadline<T>(delayMs:Long,private val send:(Boolean)->T) {
    companion object {
        private val acks=ScheduledThreadPoolExecutor(1) {task->
            Thread({
                if(BuildConfig.PDV_CHANNEL && android.os.Build.VERSION.SDK_INT>=33){
                    android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND)
                }
                task.run()
            },"monitoria-fiscal-ack").apply {isDaemon=true}
        }.apply {removeOnCancelPolicy=true}
    }

    private val started=AtomicBoolean(false)
    private val receipt=CompletableFuture<T>()
    private val fallback=acks.schedule({sendOnce(false)},delayMs.coerceAtLeast(0L),
        TimeUnit.MILLISECONDS)

    fun awaitingVisual():Boolean=!started.get()

    fun complete(visualSubmitted:Boolean):T {
        sendOnce(visualSubmitted)
        fallback.cancel(false)
        try {return receipt.join()}
        catch(e:CompletionException){throw e.cause?:e}
    }

    private fun sendOnce(visualSubmitted:Boolean) {
        if(started.compareAndSet(false,true)){
            try {receipt.complete(send(visualSubmitted))}
            catch(t:Throwable){receipt.completeExceptionally(t)}
        }
    }
}
